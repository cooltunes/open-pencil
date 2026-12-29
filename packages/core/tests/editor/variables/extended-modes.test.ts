import { afterEach, describe, expect, test } from 'bun:test'

import { createEditor, type Editor } from '@open-pencil/core'
import { convertColor } from '@open-pencil/scene-graph/color'
import { selectableModes } from '@open-pencil/scene-graph/variables'
import { expectDefined } from '@open-pencil/test-support/assert'

let editor: Editor

afterEach(() => editor.dispose())

const RED = { r: 1, g: 0, b: 0, a: 1 }

/** A layer in the second mode of `Brand`, which gives the library's `Size`, 8, the value 48. */
function branded() {
  editor = createEditor()
  const { graph } = editor
  const theme = graph.createCollection('Theme')
  const size = graph.createVariable('Size', 'FLOAT', theme.id, 8)
  const accent = graph.createVariable('Accent', 'COLOR', theme.id, { r: 0, g: 0, b: 1, a: 1 })
  const parentModeId = theme.defaultModeId
  graph.addCollection({
    id: 'brand',
    name: 'Brand',
    modes: ['light', 'dark'].map((modeId) => ({ modeId, name: modeId, parentModeId })),
    defaultModeId: 'light',
    variableIds: [],
    extension: {
      parentCollectionId: theme.id,
      variableOverrides: { [size.id]: { dark: 48 }, [accent.id]: { dark: RED } }
    }
  })
  const layer = graph.createNode('RECTANGLE', editor.state.currentPageId, {
    width: 48,
    boundVariables: { width: size.id },
    variableModes: { [theme.id]: 'dark' }
  })
  const width = () => graph.getNode(layer.id)?.width
  const sizeIn = (modeId: string) => graph.resolveVariable(size.id, modeId)
  return { graph, theme, size, accent, layer, width, sizeIn }
}

describe('a mode of a collection that extends another', () => {
  test('takes its layers’ sizes with it when removed, and brings them back with undo', () => {
    const { width, sizeIn } = branded()
    editor.removeMode('brand', 'dark')
    expect([sizeIn('dark'), width()]).toEqual([8, 8])
    editor.undo.undo()
    expect([sizeIn('dark'), width()]).toEqual([48, 48])
    editor.undo.redo()
    expect([sizeIn('dark'), width()]).toEqual([8, 8])
  })

  test('keeps its values and its parent mode in a duplicate', () => {
    const { graph, theme, sizeIn } = branded()
    const copy = expectDefined(editor.duplicateMode('brand', 'dark'), 'copy')
    expect(sizeIn(copy)).toBe(48)
    expect(graph.variableCollections.get('brand')?.modes.at(-1)?.parentModeId).toBe(
      theme.defaultModeId
    )
  })

  test('converts its colors with the document’s profile', async () => {
    const { graph, accent } = branded()
    await editor.setDocumentColorSpace('display-p3', 'convert')
    expect(graph.resolveVariable(accent.id, 'dark')).toEqual(
      convertColor(RED, 'srgb', 'display-p3', 'map')
    )
    editor.undo.undo()
    expect(graph.resolveVariable(accent.id, 'dark')).toEqual(RED)
  })

  test('is offered after its collection was deleted only where a layer shows it', () => {
    const { graph, theme } = branded()
    editor.removeCollection('brand')
    const names = (shown?: (modeId: string) => boolean) =>
      selectableModes(graph, theme, shown).map((mode) => mode.modeId)
    expect(names()).toEqual([theme.defaultModeId])
    expect(names((modeId) => modeId === 'dark')).toEqual([theme.defaultModeId, 'dark'])
  })
})
