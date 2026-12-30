import type { ItemMark } from '../shared/agent-map/types'
import { itemMark, sections } from './item-state'
import { untagged } from './quoted'
import type { Board, Chat } from './shared'

const intro =
  'This is your own checklist, as the person sees it in the app now. Keeping it true is part of your job.'
const states: Record<Exclude<ItemMark, 'done'>, string> = {
  open: 'Not started',
  failed: 'Failed',
  started: 'Started',
  doing: 'Being worked on',
  asks: 'Waiting for you',
  ready: 'Ready',
  update: 'In the next update',
  confirm: 'Installed, awaiting confirmation'
}
const lastToolReply = new WeakMap<Chat, number>()
const interval = 10 * 60_000
const oneLine = (text: string) =>
  untagged(text)
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .trim()

export function cutNote(note: string, size: (text: string) => number, limit: number) {
  if (size(note) <= limit) {
    return note
  }
  let remaining = limit - size('…')
  let text = ''
  for (const char of note) {
    remaining -= size(char)
    if (remaining < 0) {
      break
    }
    text += char
  }
  return text + '…'
}

export const checklistManager = (node: Chat) => !!node.kept && !node.task && !node.observed

export function checklistContext(board: Board, actor: Chat, raw: string, now = Date.now()) {
  if (!checklistManager(actor)) {
    return
  }
  try {
    const { hook_event_name: event, agent_id: child, turn_id: turn } = JSON.parse(raw)
    const codex = actor.agent === 'codex'
    if (codex !== (typeof turn === 'string' && !!turn)) {
      return
    }
    if (child != null || (event !== 'UserPromptSubmit' && event !== 'PostToolUse')) {
      return
    }
    if (event === 'PostToolUse' && now - (lastToolReply.get(actor) ?? -Infinity) < interval) {
      return
    }
    const rows = sections(board, actor).flatMap((area) =>
      area.checks.flatMap((row) => {
        const state = itemMark(board, area, row)
        return state === 'done'
          ? []
          : [
              {
                line: `${states[state]} | ${oneLine(row.text)} | ${oneLine(row.id)} | `,
                note: oneLine(
                  [row.failed, row.question, row.waits, row.progress, row.files, row.proof]
                    .filter(Boolean)
                    .join(' · ')
                )
              }
            ]
      })
    )
    // UTF-8 bytes give Codex a conservative token budget even for unusual text.
    const size = codex ? Buffer.byteLength : (text: string) => text.length
    const cap = codex ? 2500 : 10_000
    const budget = cap - size(intro) - rows.reduce((total, row) => total + size(row.line) + 1, 0)
    const notes = rows.filter((row) => row.note).length
    if (budget < notes * size('…')) {
      return
    }
    const limit = Math.min(500, Math.floor(budget / Math.max(notes, 1)))
    const text = [intro, ...rows.map(({ line, note }) => line + cutNote(note, size, limit))].join(
      '\n'
    )
    if (event === 'PostToolUse') {
      lastToolReply.set(actor, now)
    }
    return text
  } catch {
    return
  }
}
