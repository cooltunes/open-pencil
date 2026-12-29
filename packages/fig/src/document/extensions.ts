import type { NodeChange } from '@open-pencil/kiwi/fig/codec'
import { guidToString } from '@open-pencil/kiwi/fig/guid'
import type { SceneGraph, VariableCollection } from '@open-pencil/scene-graph'

import { createResourceResolver, type ResourceResolver } from './resource-reference'
import { modeValues, type VariableReadReporters } from './variables'

/** The collection each mode belongs to, to find a parent the record names only by its modes. */
function modeOwners(resources: readonly NodeChange[]): Map<string, string> {
  const owners = new Map<string, string>()
  for (const { type, guid, variableSetModes } of resources) {
    if (type !== 'VARIABLE_SET' || !guid) continue
    for (const mode of variableSetModes ?? []) owners.set(guidToString(mode.id), guidToString(guid))
  }
  return owners
}

/** Marks the collections that extend another, and names the parent mode of each of their modes. */
function readExtensions(
  graph: SceneGraph,
  resources: readonly NodeChange[],
  resolve: ResourceResolver
): void {
  let owners: Map<string, string> | undefined
  for (const record of resources) {
    if (record.type !== 'VARIABLE_SET' || !record.guid) continue
    const id = guidToString(record.guid)
    const collection = graph.variableCollections.get(id)
    const parentModes = new Map(
      (record.variableSetModes ?? []).flatMap((mode) =>
        mode.parentModeId ? [[guidToString(mode.id), guidToString(mode.parentModeId)] as const] : []
      )
    )
    if (!collection || parentModes.size === 0) continue
    owners ??= modeOwners(resources)
    const [firstParentMode] = parentModes.values()
    const parentCollectionId = resolve(record.backingVariableSetId) ?? owners.get(firstParentMode)
    if (!parentCollectionId || !graph.variableCollections.has(parentCollectionId)) continue
    collection.extension = { parentCollectionId, variableOverrides: {} }
    for (const mode of collection.modes) mode.parentModeId = parentModes.get(mode.modeId)
  }
}

/** Reads one record's values into the collection it belongs to; false when it cannot. */
function readOverride(
  graph: SceneGraph,
  record: NodeChange,
  collection: VariableCollection | undefined,
  variableId: string | undefined,
  resolve: ResourceResolver,
  onUnsupportedExpression: VariableReadReporters['onUnsupportedVariableExpression']
): boolean {
  const variable = variableId && graph.variables.get(variableId)
  if (!collection?.extension || !variable) return false
  const modes = collection.modes.map((mode) => mode.modeId)
  const entries = record.variableDataValues?.entries ?? []
  // Values only for modes the collection no longer has say nothing.
  if (entries.length > 0 && !entries.some((entry) => modes.includes(guidToString(entry.modeID))))
    return true
  try {
    collection.extension.variableOverrides[variable.id] = modeValues(
      { ...record, variableResolvedType: variable.type },
      modes,
      resolve,
      onUnsupportedExpression
    )
    return true
  } catch {
    // The library's value stays, and the caller reports the record.
    return false
  }
}

/**
 * Reads which collections extend another and the values they give its variables, reporting the
 * values that cannot be read by the graph ids of their collection and variable.
 */
export function readExtendedCollections(
  graph: SceneGraph,
  reader: {
    readonly variableOverrides: readonly NodeChange[]
    readonly resources: readonly NodeChange[]
  },
  { onUnsupportedVariableOverride: report, onUnsupportedVariableExpression }: VariableReadReporters
): void {
  const { resources, variableOverrides } = reader
  const resolve = createResourceResolver(resources)
  readExtensions(graph, resources, resolve)
  for (const record of variableOverrides) {
    const collectionId = resolve(record.variableSetID)
    const variableId = resolve(record.overriddenVariableId)
    if (!record.guid || !collectionId) continue
    const collection = graph.variableCollections.get(collectionId)
    if (
      !readOverride(graph, record, collection, variableId, resolve, onUnsupportedVariableExpression)
    )
      report?.({
        sourceId: guidToString(record.guid),
        collectionId,
        variableId,
        reason: 'unsupported-variable-override'
      })
  }
}
