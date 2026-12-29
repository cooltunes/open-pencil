import 'fake-indexeddb/auto'
import { describe, expect, test } from 'bun:test'

import { createTab } from '@/app/tabs'

import { request, useAutomationHandlerGlobals } from '#tests/helpers/automation/handlers'

useAutomationHandlerGlobals()

describe('undo and redo', () => {
  test('step through automation changes and report their labels', async () => {
    const tab = createTab()
    const store = tab.store
    const node = store.createShape('RECTANGLE', 0, 0, 100, 100)
    await request('tool', {
      document_id: tab.id,
      name: 'update_node',
      args: { id: node, opacity: 0.5 }
    })

    const undone = await request('undo', { document_id: tab.id })
    expect(undone.result).toEqual({ applied: true, label: 'Agent: update_node' })
    expect(store.graph.getNode(node)?.opacity).toBe(1)

    const redone = await request('redo', { document_id: tab.id })
    expect(redone.result).toEqual({ applied: true, label: 'Agent: update_node' })
    expect(store.graph.getNode(node)?.opacity).toBe(0.5)
  })

  test('undo goes back to a checkpoint in one call', async () => {
    const tab = createTab()
    const document_id = tab.id
    const node = tab.store.createShape('RECTANGLE', 0, 0, 100, 100)
    const setOpacity = (opacity: number) =>
      request('tool', { document_id, name: 'update_node', args: { id: node, opacity } })
    const mark = async () => (await request('checkpoint', { document_id })).result.checkpoint
    const opacity = () => tab.store.graph.getNode(node)?.opacity

    await setOpacity(0.9)
    const checkpoint = await mark()
    expect((await request('undo', { document_id, to: checkpoint })).result).toEqual({
      applied: false,
      label: null,
      undone: 0
    })
    await setOpacity(0.5)
    await setOpacity(0.2)
    expect((await request('undo', { document_id, to: checkpoint })).result).toMatchObject({
      applied: true,
      undone: 2
    })
    expect(opacity()).toBe(0.9)

    await setOpacity(0.4)
    tab.store.updateNodeWithUndo(node, { opacity: 0.3 }, 'Set opacity')
    await setOpacity(0.1)
    await expect(request('undo', { document_id, to: checkpoint })).rejects.toThrow(
      'A change since the checkpoint ("Set opacity") was made in the editor'
    )
    await expect(request('undo', { document_id, to: 'gone' })).rejects.toThrow(
      'Checkpoint "gone" is not in the document'
    )
    expect(opacity()).toBe(0.1)
  })

  test('wait while the user types, which undo would take back', async () => {
    const tab = createTab()
    const document_id = tab.id
    const id = tab.store.createShape('TEXT', 0, 0, 100, 20)
    const { checkpoint } = (await request('checkpoint', { document_id })).result
    await request('tool', { document_id, name: 'update_node', args: { id, opacity: 0.5 } })
    tab.store.startTextEditing(id)
    await expect(request('undo', { document_id, to: checkpoint })).rejects.toThrow(
      'Text is being edited in the app'
    )
    await expect(request('undo', { document_id })).rejects.toThrow('Text is being edited')
    expect(tab.store.graph.getNode(id)?.opacity).toBe(0.5)
  })

  test('a checkpoint before any change names one document’s history', async () => {
    const [first, second] = [createTab(), createTab()]
    first.store.undo.clear()
    const { checkpoint } = (await request('checkpoint', { document_id: first.id })).result
    await expect(request('undo', { document_id: second.id, to: checkpoint })).rejects.toThrow(
      'not in the'
    )
    first.store.undo.clear()
    await expect(request('undo', { document_id: first.id, to: checkpoint })).rejects.toThrow(
      'not in the'
    )
  })

  test('a checkpoint before any change goes back to the start until steps were dropped', async () => {
    const tab = createTab()
    const document_id = tab.id
    tab.store.undo.clear()
    const { checkpoint } = (await request('checkpoint', { document_id })).result
    const create = () =>
      request('tool', {
        document_id,
        name: 'create_shape',
        args: { type: 'RECTANGLE', x: 0, y: 0, width: 40, height: 40 }
      })
    await create()
    await request('undo', { document_id, to: checkpoint })
    expect(tab.store.undo.canUndo).toBe(false)

    await create()
    const step = tab.store.undo.stacks.undo[0]
    tab.store.undo.load({
      undo: Array.from({ length: 201 }, () => ({ label: step.label, changes: [] })),
      redo: []
    })
    await expect(request('undo', { document_id, to: checkpoint })).rejects.toThrow('not in the')
    expect(tab.store.undo.stacks.undo).toHaveLength(200)
  })

  test('refuse to undo or redo a change made in the editor', async () => {
    const tab = createTab()
    const store = tab.store
    const node = store.createShape('RECTANGLE', 0, 0, 100, 100)
    store.updateNodeWithUndo(node, { opacity: 0.5 }, 'Set opacity')

    await expect(request('undo', { document_id: tab.id })).rejects.toThrow(
      'The last change ("Set opacity") was made in the editor'
    )
    expect(store.graph.getNode(node)?.opacity).toBe(0.5)

    store.undoAction()
    await expect(request('redo', { document_id: tab.id })).rejects.toThrow(
      'The last undone change ("Set opacity") was made in the editor'
    )
    expect(store.graph.getNode(node)?.opacity).toBe(1)
  })

  test('wait while the pen draws, whose last point becomes a step when undo runs', async () => {
    const tab = createTab()
    const store = tab.store
    const node = store.createShape('RECTANGLE', 0, 0, 100, 100)
    await request('tool', {
      document_id: tab.id,
      name: 'update_node',
      args: { id: node, opacity: 0.5 }
    })
    store.setTool('PEN')
    store.penAddVertex(0, 0)
    store.penAddVertex(100, 0)

    await expect(request('undo', { document_id: tab.id })).rejects.toThrow(
      'A path is being drawn with the pen'
    )
    expect(store.state.penState?.vertices).toHaveLength(2)
    expect(store.graph.getNode(node)?.opacity).toBe(0.5)
  })

  test('wait while a layer is dragged, which undo would drop', async () => {
    const tab = createTab()
    const store = tab.store
    const node = store.createShape('RECTANGLE', 0, 0, 100, 100)
    await request('tool', {
      document_id: tab.id,
      name: 'update_node',
      args: { id: node, opacity: 0.5 }
    })
    const drag = store.beginNodePreview('Resize')
    drag.update(node, { width: 200 })

    await expect(request('undo', { document_id: tab.id })).rejects.toThrow(
      'A layer is being changed in the app'
    )
    drag.commit()
    expect(store.graph.getNode(node)).toMatchObject({ width: 200, opacity: 0.5 })
  })

  test('report nothing to redo on a fresh history', async () => {
    const tab = createTab()
    const response = await request('redo', { document_id: tab.id })
    expect(response.result).toEqual({ applied: false, label: null })
  })

  test('undo reverts a layer an automation tool created', async () => {
    const tab = createTab()
    const created = await request('tool', {
      document_id: tab.id,
      name: 'create_shape',
      args: { type: 'RECTANGLE', x: 0, y: 0, width: 40, height: 40, name: 'Card' }
    })
    const id = String(created.result.id)
    expect(tab.store.graph.getNode(id)).toBeDefined()

    const undone = await request('undo', { document_id: tab.id })
    expect(undone.result).toMatchObject({ applied: true, label: 'Agent: create_shape' })
    expect(tab.store.graph.getNode(id)).toBeUndefined()
  })

  test('undo and redo of a deletion leave the layers it did not touch alone', async () => {
    const tab = createTab()
    const graph = tab.store.graph
    const kept = tab.store.createShape('RECTANGLE', 0, 0, 40, 40)
    const deleted = tab.store.createShape('RECTANGLE', 60, 0, 40, 40)
    const keptNode = graph.getNode(kept)
    const pageId = tab.store.state.currentPageId
    const order = [...(graph.getNode(pageId)?.childIds ?? [])]
    await request('tool', { document_id: tab.id, name: 'delete_nodes', args: { ids: [deleted] } })

    await request('undo', { document_id: tab.id })
    expect(graph.getNode(deleted)?.x).toBe(60)
    expect(graph.getNode(pageId)?.childIds).toEqual(order)
    expect(graph.getNode(kept)).toBe(keptNode)

    await request('redo', { document_id: tab.id })
    expect(graph.getNode(deleted)).toBeUndefined()
    expect(graph.getNode(kept)).toBe(keptNode)
  })

  test('undo reverts a render into a frame on another page', async () => {
    const tab = createTab()
    const graph = tab.store.graph
    const otherPage = graph.addPage('Other')
    const frame = graph.createNode('FRAME', otherPage.id, { width: 200, height: 200 })
    const rendered = await request('tool', {
      document_id: tab.id,
      name: 'render',
      args: {
        parent_id: frame.id,
        jsx: '<Frame name="Rendered" w={40} h={40} />'
      }
    })
    const id = String(rendered.result.id)
    expect(graph.getNode(id)?.parentId).toBe(frame.id)

    await request('undo', { document_id: tab.id })
    expect(graph.getNode(id)).toBeUndefined()
    expect(graph.getNode(frame.id)?.childIds).toEqual([])
  })

  test('undo reverts a render that replaces a layer on another page', async () => {
    const tab = createTab()
    const graph = tab.store.graph
    const otherPage = graph.addPage('Other')
    const frame = graph.createNode('FRAME', otherPage.id, { width: 200, height: 200 })
    const placeholder = graph.createNode('RECTANGLE', frame.id, { width: 40, height: 40 })
    // replace_id decides where the layer goes, so its page records the change.
    const rendered = await request('tool', {
      document_id: tab.id,
      name: 'render',
      args: {
        jsx: '<Frame name="Rendered" w={40} h={40} />',
        replace_id: placeholder.id,
        parent_id: tab.store.state.currentPageId
      }
    })
    const id = String(rendered.result.id)
    expect(graph.getNode(id)?.parentId).toBe(frame.id)

    await request('undo', { document_id: tab.id })
    expect(graph.getNode(id)).toBeUndefined()
    expect(graph.getNode(frame.id)?.childIds).toEqual([placeholder.id])
  })

  test('undo reverts a script’s edits to other pages, pages, and variables', async () => {
    const tab = createTab()
    const graph = tab.store.graph
    const otherPage = graph.addPage('Other')
    const card = graph.createNode('FRAME', otherPage.id, { name: 'Card', width: 200, height: 200 })
    const pages = graph.getPages().map((page) => page.id)
    await request('eval', {
      document_id: tab.id,
      code: `
        const other = figma.root.children.find((page) => page.name === 'Other')
        other.findOne((node) => node.name === 'Card').name = 'Renamed'
        other.name = 'Renamed page'
        figma.createPage().name = 'Added'
        const colors = figma.variables.createVariableCollection('Colors')
        figma.variables.createVariable('Brand', colors, 'COLOR')
      `
    })
    expect(graph.getNode(card.id)?.name).toBe('Renamed')
    expect(graph.variables.size).toBe(1)

    const undone = await request('undo', { document_id: tab.id })
    expect(undone.result).toMatchObject({ applied: true, label: 'Agent: eval' })
    expect(graph.getNode(card.id)?.name).toBe('Card')
    expect(graph.getNode(otherPage.id)?.name).toBe('Other')
    expect(graph.getPages().map((page) => page.id)).toEqual(pages)
    expect(graph.variables.size).toBe(0)
    expect(graph.variableCollections.size).toBe(0)

    await request('redo', { document_id: tab.id })
    expect(graph.getNode(card.id)?.name).toBe('Renamed')
    expect(graph.getPages().map((page) => page.name)).toEqual(['Page 1', 'Renamed page', 'Added'])
    expect(graph.variables.size).toBe(1)
  })

  test('a read-only eval leaves the history unchanged', async () => {
    const tab = createTab()
    await request('eval', { document_id: tab.id, code: 'return figma.currentPage.name' })
    expect(tab.store.undo.canUndo).toBe(false)
  })
})

// The stdio MCP server sends render JSX as written; these are what #830 lost on that path.
