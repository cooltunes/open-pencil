import { expect, test } from 'bun:test'

import { parseFigBuffer } from '@open-pencil/fig'
import type { NodeChange } from '@open-pencil/kiwi/fig/codec'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { expectDefined } from '@open-pencil/test-support/assert'
import {
  extendedCollectionFile,
  extendedCollectionRecords
} from '@open-pencil/test-support/fig/extended-collection'
import { guid } from '@open-pencil/test-support/fig/guid'

import { exportFigFile } from '#core/io/formats/fig/export'
import { parseFigFile, parseFigFileViaWorker } from '#core/io/formats/fig/read'
import { deserializeSceneGraph, serializeSceneGraph } from '#core/kiwi/fig/parse/transfer'
import { releaseFigPopulationWorker } from '#core/kiwi/fig/population/client'
import { readerDiagnostics } from '#core/kiwi/fig/session/document-state'

const THEME = '1:3'
const SIZE = '1:4'
const BRAND = '1:5'
const BRAND_LIGHT = '1:11'
const LAYER = '1:7'

/** A layer the library's `Theme` shows in the brand's mode, as Figma saves it. */
const BRAND_LAYER: NodeChange = {
  guid: guid(7),
  type: 'RECTANGLE',
  name: 'Card',
  phase: 'CREATED',
  parentIndex: { guid: guid(1, 0), position: '%' },
  size: { x: 24, y: 10 },
  transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
  variableModeBySetMap: {
    entries: [
      {
        variableSetID: { assetRef: { key: 'theme', version: '1' } },
        variableModeID: guid(11),
        variableSetExtensionID: { guid: guid(5) }
      }
    ]
  }
}

const brandFile = () => extendedCollectionFile([...extendedCollectionRecords(), BRAND_LAYER])

function expectBrand(graph: SceneGraph) {
  expect(graph.variableCollections.get(BRAND)).toMatchObject({
    modes: [{ modeId: BRAND_LIGHT, parentModeId: '1:10' }],
    extension: {
      parentCollectionId: THEME,
      variableOverrides: { [SIZE]: { [BRAND_LIGHT]: 24 } }
    }
  })
  expect(graph.resolveNumberVariableForNode(LAYER, SIZE)).toBe(24)
}

test('a layer in a brand’s mode takes the brand’s value, and the library keeps its own', async () => {
  const graph = await parseFigFile(await brandFile())
  expect(readerDiagnostics(graph)).toEqual([])
  expectBrand(graph)
  expect(graph.resolveVariable(SIZE)).toBe(8)
})

test('a value for a variable the file lacks is reported, whichever reader opens it', async () => {
  const records = extendedCollectionRecords().filter((record) => record.name !== 'Size')
  const bytes = await extendedCollectionFile(records)
  const missing = [
    {
      kind: 'variable-override',
      diagnostic: {
        sourceId: '1:6',
        collectionId: BRAND,
        variableId: undefined,
        reason: 'unsupported-variable-override'
      }
    }
  ]
  expect(readerDiagnostics(await parseFigFile(bytes))).toEqual(missing as never)
  const graph = await parseFigFileViaWorker(bytes.buffer, { populate: 'none' })
  try {
    expect(readerDiagnostics(graph)).toEqual(missing as never)
  } finally {
    releaseFigPopulationWorker(graph)
  }
})

test('the reader worker brings the brand’s values to the document', async () => {
  const graph = await parseFigFileViaWorker((await brandFile()).buffer, { populate: 'all' })
  try {
    expectBrand(graph)
  } finally {
    releaseFigPopulationWorker(graph)
  }
})

test('saving after an edit to the layer, its modes or the variables keeps the brand', async () => {
  const edits: ((graph: SceneGraph) => void)[] = [
    (graph) => graph.updateNode(LAYER, { name: 'Renamed' }),
    (graph) => graph.renameMode(BRAND, BRAND_LIGHT, 'Day'),
    (graph) => {
      graph.willChangeVariable(SIZE)
      expectDefined(graph.variables.get(SIZE), 'Size').name = 'Width'
    }
  ]
  for (const edit of edits) {
    const graph = await parseFigFile(await brandFile())
    edit(graph)
    const saved = await parseFigFile((await exportFigFile(graph)).slice())
    expectBrand(saved)
    expect(readerDiagnostics(saved)).toEqual([])
  }
})

test('a document without its file still writes the brand', async () => {
  const opened = await parseFigFile(await brandFile())
  const graph = deserializeSceneGraph(serializeSceneGraph(opened))
  const saved = await parseFigFile((await exportFigFile(graph)).slice())
  const brand = [...saved.variableCollections.values()].find(({ name }) => name === 'Brand')
  expect(Object.values(brand?.extension?.variableOverrides ?? {})).toHaveLength(1)
  const layer = expectDefined(
    [...saved.getAllNodes()].find(({ name }) => name === 'Card'),
    'Card'
  )
  const [size] = [...saved.variables.values()]
  expect(saved.resolveNumberVariableForNode(layer.id, size.id)).toBe(24)
})

test('a brand value changed since opening is saved under the record the file has for it', async () => {
  const graph = await parseFigFile(await brandFile())
  graph.willChangeCollection(BRAND)
  const brand = expectDefined(graph.variableCollections.get(BRAND)?.extension, 'Brand')
  brand.variableOverrides[SIZE][BRAND_LIGHT] = 32
  const bytes = (await exportFigFile(graph)).slice()
  const overrides = parseFigBuffer(bytes.buffer).nodeChanges.filter(
    (record) => record.type === 'VARIABLE_OVERRIDE'
  )
  expect(overrides).toHaveLength(1)
  expect((await parseFigFile(bytes)).resolveNumberVariableForNode(LAYER, SIZE)).toBe(32)
})
