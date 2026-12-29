import * as v from 'valibot'

import type { FigUnreadVariable } from '@open-pencil/fig'
import {
  claimNewGuid,
  collectionPluginDataNodeChange,
  easingToKiwi,
  figmaFormulaFunction,
  parseGuidOrNull,
  mapUnsupportedExpressionReferences,
  unsupportedExpressionData,
  variableAlias,
  variableMetadataNodeChange,
  safeColor
} from '@open-pencil/fig/node-change'
import type { GUID } from '@open-pencil/kiwi/fig'
import type { NodeChange, VariableDataEntry } from '@open-pencil/kiwi/fig/codec'
import { guidToString, stringToGuid } from '@open-pencil/kiwi/fig/guid'
import type {
  SceneGraph,
  SceneNode,
  VariableFormulaNode,
  Variable,
  VariableCollection,
  VariableCollectionMode,
  VariableValue
} from '@open-pencil/scene-graph'
import { fractionalPosition, orderKeyBetween } from '@open-pencil/scene-graph/order-keys'
import {
  everyVariableIdOf,
  variableIdsFollowing,
  modesDefaultFirst,
  isUnsupportedVariableValue,
  foldFormula,
  formulaTypeOf,
  isEasing,
  formulaValueType,
  inferFormulaType,
  variableFormulaSchema,
  variableColorExpressionSchema
} from '@open-pencil/scene-graph/variables'

/**
 * Identity allocation shared by the two writers. The document exporter and the clipboard
 * both emit variables, modes and shared styles ahead of the nodes that reference them; when
 * each allocated its own way the two drifted.
 */
export function assignVariableGuid(
  id: string,
  localIdCounter: { value: number },
  assignedGuidValues: Set<string>,
  nodeSourceGuidValues: Set<string>,
  keepsGuid: (id: string) => boolean = () => true
): GUID {
  const own = keepsGuid(id) ? parseGuidOrNull(id) : null
  if (own && !assignedGuidValues.has(id) && !nodeSourceGuidValues.has(id)) {
    assignedGuidValues.add(id)
    return own
  }
  return claimNewGuid(0, localIdCounter, assignedGuidValues)
}

export function variableResourceIds(graph: SceneGraph): string[] {
  return [
    ...graph.variables.keys(),
    ...[...graph.variableCollections].flatMap(([collectionId, { modes }]) => [
      collectionId,
      ...modes.map(({ modeId }) => modeId)
    ])
  ]
}

export function assignVariableGuids(
  graph: SceneGraph,
  localIdCounter: { value: number },
  varIdToGuid: Map<string, GUID>,
  modeIdToGuid: Map<string, GUID>,
  assignedGuidValues: Set<string>,
  nodeSourceGuidValues: Set<string>,
  keepsGuid?: (id: string) => boolean
): void {
  for (const [colId, col] of graph.variableCollections) {
    const colGuid = assignVariableGuid(
      colId,
      localIdCounter,
      assignedGuidValues,
      nodeSourceGuidValues,
      keepsGuid
    )
    varIdToGuid.set(colId, colGuid)
    for (const mode of col.modes) {
      const modeGuid = assignVariableGuid(
        mode.modeId,
        localIdCounter,
        assignedGuidValues,
        nodeSourceGuidValues,
        keepsGuid
      )
      modeIdToGuid.set(mode.modeId, modeGuid)
    }
    for (const varId of everyVariableIdOf(graph, colId)) {
      const varGuid = assignVariableGuid(
        varId,
        localIdCounter,
        assignedGuidValues,
        nodeSourceGuidValues,
        keepsGuid
      )
      varIdToGuid.set(varId, varGuid)
    }
    for (const varId of Object.keys(col.extension?.variableOverrides ?? {}))
      varIdToGuid.set(
        overrideKey(colId, varId),
        claimNewGuid(0, localIdCounter, assignedGuidValues)
      )
  }
}

/** Where a write keeps the GUID of the value a collection gives a parent's variable. */
const overrideKey = (collectionId: string, variableId: string) => `${collectionId}/${variableId}`

function overriddenValues(graph: SceneGraph, collectionId = '', variableId = '') {
  return graph.variableCollections.get(collectionId)?.extension?.variableOverrides[variableId]
}

/** What an extended collection's record and modes say of the collection it extends. */
function extensionFields(
  graph: SceneGraph,
  collection: VariableCollection,
  ids: ReadonlyMap<string, GUID>,
  modes: ReadonlyMap<string, GUID>
) {
  const parent =
    collection.extension && graph.variableCollections.get(collection.extension.parentCollectionId)
  if (!parent) return { set: {}, mode: () => ({}) }
  const parentSet = resourceReference(parent, ids)
  return {
    set: {
      backingVariableSetId: parentSet,
      isCollectionExtendable: true,
      inheritedVariableIds: {
        variableIds: variableIdsFollowing(graph, parent.id).flatMap((id) => {
          const variable = graph.variables.get(id)
          return variable && !variable.deleted
            ? [{ variableId: resourceReference(variable, ids) }]
            : []
        })
      }
    },
    mode: ({ parentModeId }: VariableCollectionMode) =>
      parentModeId
        ? {
            parentVariableSetId: parentSet,
            parentModeId: modes.get(parentModeId) ?? stringToGuid(parentModeId)
          }
        : {}
  }
}

/** A variable or collection as other records name it: by its library key, as Figma does. */
function resourceReference(
  { id, key, version }: Pick<Variable | VariableCollection, 'id' | 'key' | 'version'>,
  ids: ReadonlyMap<string, GUID>
) {
  return key ? { assetRef: { key, version } } : { guid: ids.get(id) ?? stringToGuid(id) }
}

/** Values by mode as a record holds them. */
function modeEntries(
  graph: SceneGraph,
  values: Variable['valuesByMode'],
  type: Variable['type'],
  ids: Map<string, GUID>,
  modes: Map<string, GUID>
): NodeChange['variableDataValues'] {
  return {
    entries: Object.entries(values).map(([mode, value]) => ({
      modeID: modes.get(mode) ?? stringToGuid(mode),
      variableData: variableValueToKiwi(graph, value, type, ids, modes)
    }))
  }
}

/** The values extended collections give their parent's variables, but for those `kept` has. */
function appendVariableOverrides(
  graph: SceneGraph,
  changes: NodeChange[],
  parent: GUID,
  ids: Map<string, GUID>,
  modes: Map<string, GUID>,
  nextPosition: () => string,
  kept: ReadonlySet<string>
): void {
  for (const collection of graph.variableCollections.values()) {
    for (const [variableId, values] of Object.entries(
      collection.extension?.variableOverrides ?? {}
    )) {
      const key = overrideKey(collection.id, variableId)
      const guid = ids.get(key)
      const variable = graph.variables.get(variableId)
      if (kept.has(key) || !guid || !variable || Object.keys(values).length === 0) continue
      changes.push({
        guid,
        parentIndex: { guid: parent, position: nextPosition() },
        type: 'VARIABLE_OVERRIDE',
        phase: 'CREATED',
        variableSetID: { guid: ids.get(collection.id) ?? stringToGuid(collection.id) },
        overriddenVariableId: resourceReference(variable, ids),
        variableDataValues: modeEntries(graph, values, variable.type, ids, modes)
      })
    }
  }
}

/**
 * Where Figma lists each mode: where the file saved it, and a new mode after the rest. A
 * collection made in OpenPencil lists its modes in their order.
 */
function modeSortPositions(modes: readonly VariableCollectionMode[]) {
  if (modes.every((mode) => !mode.sortPosition))
    return modes.map((mode, index) => ({ mode, sortPosition: fractionalPosition(index) }))
  let last = modes.reduce<string | null>(
    (highest, mode) =>
      mode.sortPosition && (!highest || mode.sortPosition > highest) ? mode.sortPosition : highest,
    null
  )
  return modes.map((mode) => {
    if (mode.sortPosition) return { mode, sortPosition: mode.sortPosition }
    last = orderKeyBetween(last, null)
    return { mode, sortPosition: last }
  })
}

/**
 * Shared styles live on the internal canvas and need a GUID before any node cites them. A style
 * read from Figma keeps the GUID it came with, which its ID spells; the others take new ones.
 */
export function assignSharedStyleGuids(
  styles: readonly SceneNode[],
  localIdCounter: { value: number },
  nodeIdToGuid: Map<string, GUID>,
  assignedGuidValues: Set<string>
): void {
  for (const style of styles) {
    if (nodeIdToGuid.has(style.id)) continue
    // A style read from Figma keeps its GUID, compared in the form the ID parses to.
    const imported = style.source.id ? parseGuidOrNull(style.source.id) : null
    const value = imported ? guidToString(imported) : null
    if (imported && value && !assignedGuidValues.has(value)) {
      nodeIdToGuid.set(style.id, imported)
      assignedGuidValues.add(value)
      continue
    }
    nodeIdToGuid.set(style.id, claimNewGuid(1, localIdCounter, assignedGuidValues))
  }
}

function variableValueToKiwi(
  graph: SceneGraph,
  value: VariableValue,
  type: string,
  ids: Map<string, GUID>,
  modes?: ReadonlyMap<string, GUID>
): VariableDataEntry {
  if (isUnsupportedVariableValue(value)) {
    const data = unsupportedExpressionData(value.value)
    mapUnsupportedExpressionReferences(
      data,
      (_, index) => {
        const id = value.references[index]
        return id && graph.variables.has(id) ? variableAlias(graph, id, ids) : undefined
      },
      (guid, index) => modes?.get(value.modes[index] ?? '') ?? guid
    )
    return data
  }
  if (typeof value === 'object' && 'expression' in value && value.expression === 'FORMULA') {
    const formula = v.parse(variableFormulaSchema, value)
    if (formula.type !== type) throw new Error('Formula type does not match variable type')
    return formulaToKiwi(graph, formula.value, ids)
  }
  if (typeof value === 'object' && 'expression' in value) {
    const expression = v.parse(variableColorExpressionSchema, value)
    if (type !== 'COLOR') throw new Error('Color expression requires a color variable')
    return {
      dataType: 'EXPRESSION',
      resolvedDataType: 'COLOR',
      value: {
        expressionValue: {
          expressionFunction: expression.expression,
          expressionArguments: [
            variableValueToKiwi(graph, expression.color, 'COLOR', ids),
            variableValueToKiwi(graph, expression.opacity, 'FLOAT', ids)
          ]
        }
      }
    }
  }
  if (typeof value === 'object' && 'aliasId' in value)
    return {
      value: { alias: variableAlias(graph, value.aliasId, ids) },
      dataType: 'ALIAS',
      resolvedDataType: type
    }
  if (type === 'COLOR' && typeof value === 'object' && 'r' in value)
    return { value: { colorValue: safeColor(value) }, dataType: type, resolvedDataType: type }
  if (type === 'BOOLEAN')
    return { value: { boolValue: !!value }, dataType: type, resolvedDataType: type }
  if (type === 'STRING')
    return {
      value: { textValue: typeof value === 'string' ? value : JSON.stringify(value) },
      dataType: type,
      resolvedDataType: type
    }
  if (type === 'EASING' && isEasing(value))
    return { value: { easingValue: easingToKiwi(value) }, dataType: type, resolvedDataType: type }
  // A timing is a number of seconds, written as one, as Figma writes it.
  return {
    value: { floatValue: Number(value) },
    dataType: 'FLOAT',
    resolvedDataType: type === 'TIMING' ? type : 'FLOAT'
  }
}

function formulaToKiwi(
  graph: SceneGraph,
  node: VariableFormulaNode,
  ids: Map<string, GUID>
): VariableDataEntry {
  const typeOf = (id: string) => graph.variables.get(id)?.type
  const formulaTypeOfId = (id: string) => formulaTypeOf(typeOf(id))
  const known = <T>(type: T | undefined) => {
    if (!type) throw new Error('Formula references a missing variable')
    return type
  }
  return foldFormula<VariableDataEntry>(node, {
    literal: (value) => variableValueToKiwi(graph, value, formulaValueType(value), ids),
    reference: (id) => variableValueToKiwi(graph, { aliasId: id }, known(typeOf(id)), ids),
    operation: (operation, operands) => ({
      dataType: 'EXPRESSION',
      resolvedDataType: known(inferFormulaType(operation, formulaTypeOfId)),
      value: {
        expressionValue: {
          expressionFunction: figmaFormulaFunction(operation.operator),
          expressionArguments: operands
        }
      }
    })
  })
}

/**
 * Order keys for one parent, in call order. Collections, variables, shared styles and the
 * canvas's own layers all append to the internal canvas, so they share one sequence rather
 * than each numbering from zero and handing siblings the same key.
 */
export function sequentialPositions(start = 0): () => string {
  let index = start
  return () => fractionalPosition(index++)
}

/** The values extended collections give, and the records the document never read. */
function appendKeptVariableRecords(
  graph: SceneGraph,
  changes: NodeChange[],
  parent: GUID,
  ids: Map<string, GUID>,
  modes: Map<string, GUID>,
  nextPosition: () => string,
  unread: readonly FigUnreadVariable[]
): void {
  const kept = new Set(
    unread.flatMap(({ collectionId, variableId }) =>
      collectionId && variableId ? [overrideKey(collectionId, variableId)] : []
    )
  )
  appendVariableOverrides(graph, changes, parent, ids, modes, nextPosition, kept)
  for (const { record, collectionId, variableId } of unread) {
    // One the file already left without a collection stays as it was.
    if (collectionId && !graph.variableCollections.has(collectionId)) continue
    const written = structuredClone(record)
    // A record named its collection as its parent, which the internal canvas now is.
    if (!written.variableSetID && collectionId)
      written.variableSetID = { guid: ids.get(collectionId) ?? stringToGuid(collectionId) }
    // A value the document did read is written as it is now, under the record the file has for it.
    const values = overriddenValues(graph, collectionId, variableId)
    const variable = variableId ? graph.variables.get(variableId) : undefined
    if (values && Object.keys(values).length === 0) continue
    if (values && variable)
      written.variableDataValues = modeEntries(graph, values, variable.type, ids, modes)
    changes.push({ ...written, parentIndex: { guid: parent, position: nextPosition() } })
  }
}

/**
 * The document's collections and variables, deleted ones included, then the variable records it
 * never read, which go back as the file saved them unless their collection is gone.
 */
export function appendVariableNodeChanges(
  graph: SceneGraph,
  changes: NodeChange[],
  parent: GUID,
  ids: Map<string, GUID>,
  modes: Map<string, GUID>,
  nextPosition: () => string = sequentialPositions(),
  unread: readonly FigUnreadVariable[] = []
): void {
  const modeKey = (modeId: string) => guidToString(modes.get(modeId) ?? stringToGuid(modeId))
  for (const collection of graph.variableCollections.values()) {
    const guid = ids.get(collection.id) ?? stringToGuid(collection.id)
    const extension = extensionFields(graph, collection, ids, modes)
    changes.push({
      guid,
      parentIndex: { guid: parent, position: nextPosition() },
      type: 'VARIABLE_SET',
      name: collection.name,
      phase: 'CREATED',
      strokeAlign: 'CENTER',
      strokeJoin: 'BEVEL',
      variableSetModes: modeSortPositions(modesDefaultFirst(collection)).map(
        ({ mode, sortPosition }) => ({
          id: modes.get(mode.modeId) ?? stringToGuid(mode.modeId),
          name: mode.name,
          sortPosition,
          ...extension.mode(mode)
        })
      ),
      ...extension.set,
      pluginData: collectionPluginDataNodeChange(collection, modeKey),
      key: collection.key,
      version: collection.version,
      isPublishable: collection.hiddenFromPublishing ? false : undefined,
      ...(collection.deleted ? { isSoftDeleted: true } : {})
    })
    const variables = everyVariableIdOf(graph, collection.id).flatMap(
      (id) => graph.variables.get(id) ?? []
    )
    for (const variable of variables) {
      const id = variable.id
      changes.push({
        guid: ids.get(id) ?? stringToGuid(id),
        parentIndex: { guid: parent, position: nextPosition() },
        type: 'VARIABLE',
        name: variable.name,
        phase: 'CREATED',
        strokeAlign: 'CENTER',
        strokeJoin: 'BEVEL',
        // A collection with a library key is named by it, as Figma names a library's.
        variableSetID: collection.key
          ? { assetRef: { key: collection.key, version: collection.version } }
          : { guid },
        variableResolvedType: variable.type,
        variableDataValues: modeEntries(graph, variable.valuesByMode, variable.type, ids, modes),
        ...variableMetadataNodeChange(variable, modeKey),
        key: variable.key,
        version: variable.version,
        ...(variable.deleted ? { isSoftDeleted: true } : {})
      })
    }
  }
  appendKeptVariableRecords(graph, changes, parent, ids, modes, nextPosition, unread)
}
