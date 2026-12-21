// Asked before every edit: is the file free? One that another agent has is held back, in words.
import { editAsync } from './claims-async'
import type { Hook } from './program-events'
import { teamOf } from './preferences'
import { boards } from './starts'
import type { Chat, View } from './shared'

export type Note = string | { deny: string }
const EDITS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

/** The files a step changes: one for Claude, every file of a patch for Codex. */
function changed(f: Hook) {
  const input = f.tool_input ?? {}
  const one = EDITS.includes(f.tool_name ?? '') ? (input.file_path ?? input.notebook_path) : ''
  const many = Array.isArray(input.files) ? input.files : []
  return [one, ...many].filter((x): x is string => typeof x === 'string' && !!x)
}

const calls = new WeakMap<Chat, Set<string>>()
/** No step of it runs now: it thinks, or sits at its prompt. Not known: no. */
export const idleCalls = (n: Chat) => calls.get(n)?.size === 0
/** When its last step ended: one that ended a step just now goes from step to step. */
const ends = new WeakMap<Chat, number>()
export const lastStep = (n: Chat) => ends.get(n)
/** Steps that run beside this one. */
export function beside(n: Chat, f: Hook) {
  const id = f.tool_use_id ?? f.tool_name ?? ''
  return [...(calls.get(n) ?? [])].filter((x) => x !== id).length
}
/** A step that is not allowed never reports its end. */
export const dropCall = (n: Chat, f: Hook) =>
  void calls.get(n)?.delete(f.tool_use_id ?? f.tool_name ?? '')
/** Counts the steps that run, its sub agents' steps too. */
export function noteCall(n: Chat, f: Hook) {
  const set = calls.get(n) ?? new Set()
  calls.set(n, set)
  const id = f.tool_use_id ?? f.tool_name ?? ''
  if (f.hook_event_name === 'PreToolUse') {
    set.add(id)
  } else if (f.hook_event_name.startsWith('PostToolUse')) {
    set.delete(id)
    ends.set(n, Date.now())
  } else if (['UserPromptSubmit', 'Stop', 'SessionStart'].includes(f.hook_event_name)) {
    set.clear()
  }
}
export async function beforeEdit(view: View, n: Chat, f: Hook): Promise<Note | undefined> {
  if (teamOf(view.settings).mode === 'off') {
    return
  }
  const also: string[] = []
  for (const file of changed(f)) {
    const answer = await editAsync(boards, n, file, n.folder || view.folder, Date.now())
    if (answer.held) {
      dropCall(n, f)
      return { deny: answer.held }
    }
    if (answer.also) {
      also.push(answer.also)
    }
  }
  return also.join('\n') || undefined
}
