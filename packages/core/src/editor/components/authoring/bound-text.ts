import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  applyComponentPropertyValue,
  componentPropertyDefinitions,
  findComponentPropertyTargets,
  recordAssignmentOverride
} from '@open-pencil/scene-graph/components'

import { pathTextEditChanges } from '#core/editor/text/path-edit'
import { textAutoResizeChanges } from '#core/layout/text/auto-resize'

import { componentAuthoringContext, componentPropertySources } from './context'

export function componentPropertyTextChanges(
  graph: SceneGraph,
  node: SceneNode,
  value: string
): Partial<SceneNode> {
  const changes = { text: value }
  return {
    ...changes,
    ...textAutoResizeChanges(graph, node, changes),
    ...pathTextEditChanges(node, changes)
  }
}

/** What showing `text` changes on each layer, resizing included. */
function layerTextChanges(graph: SceneGraph, layers: SceneNode[], text: string) {
  return layers.map((layer) => ({
    id: layer.id,
    changes: componentPropertyTextChanges(graph, layer, text)
  }))
}

/**
 * Text written into a layer a text property drives becomes the property's value, as in Figma:
 * the default when the layer is in the main component, the instance's value when it is in an
 * instance. Returns the write, which gives the layers to lay out again, or null when no property
 * changes; the layer's own text is the caller's to write.
 */
export function boundTextEdit(
  graph: SceneGraph,
  nodeId: string,
  text: string
): (() => string[]) | null {
  const node = graph.getNode(nodeId)
  const propertyId = node?.componentPropertyReferences.find(
    (reference) => reference.field === 'TEXT'
  )?.propertyId
  if (!node || !propertyId) return null
  return componentAuthoringContext(graph, nodeId)
    ? defaultEdit(graph, node, propertyId, text)
    : instanceValueEdit(graph, node, propertyId, text)
}

function defaultEdit(graph: SceneGraph, node: SceneNode, propertyId: string, text: string) {
  const context = componentAuthoringContext(graph, node.id)
  const owner = context?.owners.find((item) =>
    item.componentPropertyDefinitions.some((definition) => definition.id === propertyId)
  )
  const definition = owner?.componentPropertyDefinitions.find((item) => item.id === propertyId)
  if (!owner || !definition || definition.defaultValue === text) return null
  const definitions = owner.componentPropertyDefinitions.map((item) =>
    item.id === propertyId ? { ...item, defaultValue: text } : item
  )
  // Every other layer the property drives shows the same default, resized as an edit would be.
  const others = componentPropertySources(graph, owner.id, propertyId).flatMap((source) =>
    source.node.id !== node.id && source.node.type === 'TEXT' ? [source.node] : []
  )
  return () => {
    graph.updateNode(owner.id, { componentPropertyDefinitions: definitions })
    const layers = layerTextChanges(graph, others, text)
    for (const layer of layers) graph.updateNode(layer.id, layer.changes)
    return layers.map((layer) => layer.id)
  }
}

function instanceValueEdit(graph: SceneGraph, node: SceneNode, propertyId: string, text: string) {
  const instance = node.parentId
    ? graph.closest(
        node.parentId,
        (item) =>
          item.type === 'INSTANCE' &&
          componentPropertyDefinitions(graph, item).some(
            (definition) => definition.id === propertyId
          )
      )
    : undefined
  const definition = instance
    ? componentPropertyDefinitions(graph, instance).find((item) => item.id === propertyId)
    : undefined
  if (!instance || !definition) return null
  // Other layers the property drives in this instance change and resize with it, and undo with it.
  const others = findComponentPropertyTargets(graph, instance, propertyId).flatMap((target) =>
    target.node.id !== node.id && target.node.type === 'TEXT' ? [target.node] : []
  )
  const changes = layerTextChanges(graph, others, text)
  return () => {
    applyComponentPropertyValue(graph, instance.id, definition, text)
    recordAssignmentOverride(graph, instance.id, propertyId)
    for (const layer of changes) graph.updateNode(layer.id, layer.changes)
    return [instance.id]
  }
}
