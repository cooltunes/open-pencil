import { describe, expect, test } from 'bun:test'

import { SceneGraph } from '@open-pencil/scene-graph'
import { selectableModes } from '@open-pencil/scene-graph/variables'

/** `Region` extends `Brand`, which extends the library collection `Theme` and changes only `Gap`. */
function extended() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const theme = graph.createCollection('Theme')
  const dark = graph.createMode(theme.id, 'Dark') ?? ''
  const gap = graph.createVariable('Gap', 'FLOAT', theme.id, 8)
  const size = graph.createVariable('Size', 'FLOAT', theme.id, 1)
  size.valuesByMode[dark] = 2
  const extend = (
    id: string,
    parentCollectionId: string,
    parentModeId: string,
    gapValue?: number
  ) =>
    graph.addCollection({
      id,
      name: id,
      modes: [{ modeId: `${id}-dark`, name: 'Dark', parentModeId }],
      defaultModeId: `${id}-dark`,
      variableIds: [],
      extension: {
        parentCollectionId,
        variableOverrides: gapValue === undefined ? {} : { [gap.id]: { [`${id}-dark`]: gapValue } }
      }
    })
  extend('Brand', theme.id, dark, 24)
  extend('Region', 'Brand', 'Brand-dark')
  const inMode = (modeId: string) => {
    const layer = graph.createNode('FRAME', page.id, { variableModes: { [theme.id]: modeId } })
    return [gap.id, size.id].map((id) => graph.resolveNumberVariableForNode(layer.id, id))
  }
  return { graph, theme, dark, gap, inMode }
}

describe('a layer in a mode of a collection that extends its variables’ collection', () => {
  test('takes the values that collection gives, and its parent mode’s for the rest', () => {
    const { inMode, dark } = extended()
    expect(inMode('Brand-dark')).toEqual([24, 2])
    expect(inMode('Region-dark')).toEqual([24, 2])
    expect(inMode(dark)).toEqual([8, 2])
  })

  test('falls back to the collection’s default once the extending one is gone', () => {
    const { graph, inMode } = extended()
    graph.removeCollection('Brand')
    expect(inMode('Region-dark')).toEqual([8, 1])
  })

  test('does not hang on collections that extend each other', () => {
    const { graph, theme, inMode } = extended()
    const brand = graph.variableCollections.get('Brand')
    if (brand) brand.modes[0].parentModeId = 'Region-dark'
    theme.extension = { parentCollectionId: 'Region', variableOverrides: {} }
    expect(inMode('gone')).toEqual([8, 1])
    expect(inMode('Region-dark')).toEqual([24, 1])
    expect(graph.variableCollections.size).toBe(3)
  })

  test('is offered with the modes of the collection it extends', () => {
    const { graph, theme } = extended()
    expect(selectableModes(graph, theme).map((mode) => mode.name)).toEqual([
      'Mode 1',
      'Dark',
      'Brand',
      'Region'
    ])
  })
})
