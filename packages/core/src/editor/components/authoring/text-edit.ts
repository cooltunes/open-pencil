import { recordEdit } from '#core/editor/history/edit'
import type { EditorContext } from '#core/editor/types'

import { boundTextEdit } from './bound-text'

/**
 * Gives the property that drives a layer the text typed into it (`boundTextEdit`). The caller
 * records the edit itself; this records the property change beside it.
 */
export function applyBoundTextEdit(ctx: EditorContext, nodeId: string, text: string): void {
  const edit = boundTextEdit(ctx.graph, nodeId, text)
  if (!edit) return
  recordEdit(ctx, { label: 'Edit text', selection: 'keep' }, () => {
    for (const id of edit()) ctx.runLayoutForNode(id)
  })
  ctx.requestRender()
}
