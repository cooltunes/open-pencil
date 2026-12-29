import { beforeAll, describe, expect, test } from 'bun:test'

import { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import { SceneGraph } from '@open-pencil/scene-graph'
import { registerTestFont } from '@open-pencil/test-support/fonts/bundled'

import { applyOperations } from '#core/tools/analyze/diff/apply'
import { parseOperations } from '#core/tools/analyze/diff/format'
import { setText } from '#core/tools/modify/text'
import { updateNode } from '#core/tools/modify/update'

beforeAll(() => registerTestFont())

/** A Button whose Label property drives its text, shown by one instance as is and by one that assigns it. */
function buttons() {
  const graph = new SceneGraph()
  const figma = new FigmaAPI(graph)
  const button = figma.createComponent()
  const label = figma.createText()
  label.name = 'Label'
  label.characters = 'Submit'
  button.appendChild(label)
  const property = button.addComponentProperty('Label', 'TEXT', 'Submit')
  label.componentPropertyReferences = { characters: property }
  const plain = button.createInstance()
  const assigned = button.createInstance()
  assigned.setProperties({ [property]: 'Add to the pool' })
  return { graph, figma, button, label, property, plain, assigned }
}

/** Each way an agent writes a layer's text. */
const WRITES: Record<string, (figma: FigmaAPI, id: string, text: string) => unknown> = {
  update_node: (figma, id, text) => updateNode.execute(figma, { id, text }),
  set_text: (figma, id, text) => setText.execute(figma, { id, text }),
  insertCharacters: (figma, id, text) => {
    const node = figma.getNodeById(id)
    if (!node) throw new Error(`No layer ${id}`)
    node.deleteCharacters(0, node.characters.length)
    node.insertCharacters(0, text)
  },
  apply_patch: async (figma, id, text) => {
    const current = figma.getNodeById(id)?.characters
    const patch = `@@ /Label #${id}\n-text="${current}"\n+text="${text}"`
    const [result] = await applyOperations(figma, parseOperations(patch), {
      dryRun: false,
      force: true
    })
    expect(result.error).toBeUndefined()
  }
}

describe.each(Object.entries(WRITES))('%s on text a component property drives', (_name, write) => {
  test('sets the value of the instance it is in', async () => {
    const { figma, property, label, plain, assigned } = buttons()
    await write(figma, plain.children[0].id, 'File a lead')
    await write(figma, assigned.children[0].id, 'Add to the bounty')
    label.fontSize = 20

    expect(plain.componentProperties[property].value).toBe('File a lead')
    expect(assigned.componentProperties[property].value).toBe('Add to the bounty')
    expect(plain.children[0].characters).toBe('File a lead')
    expect(assigned.children[0].characters).toBe('Add to the bounty')
  })

  test('survives saving and opening again', async () => {
    const { graph, figma, label, plain, assigned } = buttons()
    await write(figma, label.id, 'Send')
    await write(figma, plain.children[0].id, 'File a lead')
    await write(figma, assigned.children[0].id, 'Add to the bounty')
    const opened = await parseFigFile(await exportFigFile(graph))
    const texts = [...opened.getAllNodes()].flatMap((node) =>
      node.type === 'TEXT' ? [node.text] : []
    )
    expect(texts.sort()).toEqual(['Add to the bounty', 'File a lead', 'Send'])
  })
})

// A patch states the link itself: plain text there replaces `property(…)` and unlinks the layer.
describe.each(Object.entries(WRITES).filter(([name]) => name !== 'apply_patch'))(
  '%s on the main component',
  (_name, write) => {
    test('sets the default in the main component, and instances keep their own', async () => {
      const { figma, button, property, label, plain, assigned } = buttons()
      await write(figma, label.id, 'Send')

      expect(button.componentPropertyDefinitions[property].defaultValue).toBe('Send')
      expect(plain.children[0].characters).toBe('Send')
      expect(assigned.children[0].characters).toBe('Add to the pool')
    })
  }
)
