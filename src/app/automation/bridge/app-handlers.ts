import * as v from 'valibot'

import { DEFAULT_HISTORY_LIMIT } from '@open-pencil/scene-graph/undo'

import type { AutomationTarget } from '@/app/automation/bridge/target'
import { isAutomationUndoLabel } from '@/app/automation/execution/editor'
import { recentFiles } from '@/app/recent-files'
import { readAutomationSettings, updateAutomationSettings } from '@/app/settings/automation'
import { switchTab } from '@/app/tabs'

export async function handleActivateDocument(
  target: AutomationTarget,
  _args: unknown
): Promise<unknown> {
  switchTab(target.documentId)
  if (target.store.state.currentPageId !== target.pageId) {
    await target.store.switchPage(target.pageId)
  }
  return { ok: true, result: { activated: true } }
}

type HistoryDirection = 'undo' | 'redo'
type DocumentStore = AutomationTarget['store']

/** What names the history before its first step, which has no step to name it. */
const HISTORY_START = 'start'

// The history is shared with the person in the editor, so automation steps back only
// through its own changes, and only while they are on top. A path being edited or drawn records
// its last change when undo runs, which would put the person's change on top, and undo drops a
// drag under way, so it waits for either to end.
function assertNotEditing(store: DocumentStore): void {
  if (store.state.nodeEditState) {
    throw new Error('The document is in vector edit mode; finish editing in the app first')
  }
  if (store.state.penState) {
    throw new Error('A path is being drawn with the pen; finish it in the app first')
  }
  if (store.isInteractiveEditing()) {
    throw new Error('A layer is being changed in the app; try again once that is done')
  }
}

function stepHistory({ store }: AutomationTarget, direction: HistoryDirection) {
  assertNotEditing(store)
  const available = direction === 'undo' ? store.undo.canUndo : store.undo.canRedo
  if (!available) return { applied: false, label: null }
  const label = direction === 'undo' ? store.undo.undoLabel : store.undo.redoLabel
  if (!isAutomationUndoLabel(label)) {
    const change = direction === 'undo' ? 'last change' : 'last undone change'
    throw new Error(
      `The ${change}${label ? ` ("${label}")` : ''} was made in the editor, not through automation; ${direction} it there`
    )
  }
  if (direction === 'undo') store.undoAction()
  else store.redoAction()
  return { applied: true, label }
}

/** How many steps were made since `checkpoint`; throws where it is no longer in the history. */
function stepsSince(store: DocumentStore, checkpoint: string): number {
  const steps = store.undo.stacks.undo
  // A full history may have dropped its first steps, so its start is no longer known.
  if (checkpoint === HISTORY_START && steps.length < DEFAULT_HISTORY_LIMIT) return steps.length
  const index = steps.findIndex((step) => step.id === checkpoint)
  if (index !== -1) return steps.length - 1 - index
  throw new Error(
    `Checkpoint "${checkpoint}" is not in the document's history: it was undone, or more than ` +
      `${DEFAULT_HISTORY_LIMIT} changes followed it. Nothing was undone`
  )
}

/** Undoes every change since `checkpoint`, or none where one of them was made in the editor. */
function undoTo({ store }: AutomationTarget, checkpoint: string) {
  assertNotEditing(store)
  const count = stepsSince(store, checkpoint)
  const made = store.undo.stacks.undo.slice(store.undo.stacks.undo.length - count)
  const own = made.find((step) => !isAutomationUndoLabel(step.label))
  if (own) {
    throw new Error(
      `A change since the checkpoint ("${own.label}") was made in the editor, not through ` +
        'automation; nothing was undone'
    )
  }
  for (let step = 0; step < count; step++) store.undoAction()
  return { applied: count > 0, label: made.at(0)?.label ?? null, undone: count }
}

/** Names the document's state now, which `undo` can go back to. */
export async function handleCheckpoint({ store }: AutomationTarget): Promise<unknown> {
  assertNotEditing(store)
  return { ok: true, result: { checkpoint: store.undo.peekUndo()?.id ?? HISTORY_START } }
}

export async function handleUndo(target: AutomationTarget, args: unknown): Promise<unknown> {
  const { to } = v.parse(v.object({ to: v.optional(v.string()) }), args ?? {})
  return { ok: true, result: to === undefined ? stepHistory(target, 'undo') : undoTo(target, to) }
}

export async function handleRedo(target: AutomationTarget, _args: unknown): Promise<unknown> {
  return { ok: true, result: stepHistory(target, 'redo') }
}

export function handleGetSettings(): unknown {
  return { ok: true, result: { settings: readAutomationSettings() } }
}

/** Local design files from the recent files list, newest first, within the user's limit. */
export function handleListRecentFiles(): unknown {
  const files = recentFiles.value.flatMap((document) =>
    document.kind === 'local'
      ? [{ path: document.path, name: document.name, updated_at: document.updatedAt }]
      : []
  )
  return { ok: true, result: { files } }
}

export function handleUpdateSettings(args: unknown): unknown {
  const settings = (args as { settings?: unknown } | undefined)?.settings
  return { ok: true, result: { settings: updateAutomationSettings(settings ?? {}) } }
}
