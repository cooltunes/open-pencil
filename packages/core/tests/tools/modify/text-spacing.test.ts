import { beforeAll, describe, expect, test } from 'bun:test'

import { FigmaAPI } from '@open-pencil/core/figma-api'
import { SceneGraph } from '@open-pencil/scene-graph'
import { registerTestFont } from '@open-pencil/test-support/fonts/bundled'

import { setFontRange } from '#core/tools/modify/text'
import { updateNode } from '#core/tools/modify/update'
import { parseToolArgs } from '#core/tools/schema'

beforeAll(() => registerTestFont())

function heading() {
  const figma = new FigmaAPI(new SceneGraph())
  const text = figma.createText()
  text.characters = 'Line one\nLine two'
  return { figma, text }
}

/** Runs a tool on the arguments as an agent sends them, before the schema reads them. */
const update = (figma: FigmaAPI, args: Record<string, unknown>) =>
  updateNode.execute(figma, parseToolArgs('update_node', updateNode.input, args))
const range = (figma: FigmaAPI, args: Record<string, unknown>) =>
  setFontRange.execute(figma, parseToolArgs('set_text_range', setFontRange.input, args))

describe('line height and letter spacing', () => {
  test.each<[number | string, unknown]>([
    [40, { unit: 'PIXELS', value: 40 }],
    ['40', { unit: 'PIXELS', value: 40 }],
    ['150%', { unit: 'PERCENT', value: 150 }],
    ['auto', { unit: 'AUTO' }]
  ])('update_node sets line height %p', async (given, expected) => {
    const { figma, text } = heading()
    text.lineHeight = { unit: 'PIXELS', value: 10 }
    const result = await update(figma, { id: text.id, line_height: given })
    expect(result).toEqual({ id: text.id, updated: ['lineHeight'] })
    expect<unknown>(text.lineHeight).toEqual(expected)
    // Two lines, laid out again at the new height.
    if (given === 40) expect(text.height).toBe(80)
  })

  test('update_node sets letter spacing, negative included', async () => {
    const { figma, text } = heading()
    await update(figma, { id: text.id, letter_spacing: '10%' })
    expect(text.letterSpacing).toEqual({ unit: 'PERCENT', value: 10 })
    await update(figma, { id: text.id, letter_spacing: -1 })
    expect(text.letterSpacing).toEqual({ unit: 'PIXELS', value: -1 })
  })

  test('set_text_range sets both on its range alone', async () => {
    const { figma, text } = heading()
    const args = { id: text.id, start: 0, end: 4, line_height: '120%', letter_spacing: 2 }
    expect(await range(figma, args)).toEqual({ id: text.id, range: { start: 0, end: 4 } })
    expect(text.getRangeLineHeight(0, 4)).toEqual({ unit: 'PERCENT', value: 120 })
    expect(text.getRangeLetterSpacing(0, 4)).toEqual({ unit: 'PIXELS', value: 2 })
    expect(text.getRangeLetterSpacing(5, 8)).not.toEqual({ unit: 'PIXELS', value: 2 })
  })

  test.each([
    { line_height: 'tall' },
    { line_height: '' },
    { line_height: -4 },
    { letter_spacing: 'auto' },
    { letter_spacing: '2em' }
  ])('refuses %p, naming the argument', (bad) => {
    const { figma, text } = heading()
    expect(() => update(figma, { id: text.id, ...bad })).toThrow(Object.keys(bad)[0])
  })
})

test('typography update_node sets in an instance outlives an edit of its component', async () => {
  const { figma, text } = heading()
  const component = figma.createComponent()
  component.appendChild(text)
  const layer = component.createInstance().children[0]
  await update(figma, { id: layer.id, line_height: 40, font_size: 30, font_weight: 700 })
  text.characters = 'Changed'
  text.fontSize = 14

  expect(layer.lineHeight).toEqual({ unit: 'PIXELS', value: 40 })
  expect(layer.fontSize).toBe(30)
  expect(layer.fontWeight).toBe(700)
})
