import { checklistManager, startChecklistInbox, messageNote } from './checklist-messages'
export { checklistManager } from './checklist-messages'
import type { ItemMark } from '../shared/agent-map/types'
import { readBoardFacts } from './board-index'
import { itemMark, sections, workersOf } from './item-state'
import { untagged } from './quoted'
import type { Board, Chat } from './shared'

const intro =
  'This is your own checklist, as the person sees it in the app now. Keeping it true is part of your job.'
const alone =
  'Rows with nobody on them can go on at the same time as yours, each with a helper: director orchestration worker-start --task-title "NAME" --spec "TASK" --item "words of the row".'
const states: Record<Exclude<ItemMark, 'done'>, string> = {
  open: 'Not started',
  failed: 'Failed',
  started: 'Started',
  doing: 'Being worked on',
  asks: 'Waiting for you',
  ready: 'Built, last check missing',
  update: 'Waits for its version',
  confirm: 'Its version is live, look at it now'
}
const lastMessages = new WeakMap<Chat, string>()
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
    const pending = startChecklistInbox(actor, now)?.pending ?? []
    const signature = pending.length
      ? `${pending[0].id}/${pending.at(-1)?.id}/${pending.length}`
      : ''
    if (
      event === 'PostToolUse' &&
      signature === (lastMessages.get(actor) ?? '') &&
      now - (lastToolReply.get(actor) ?? -Infinity) < interval
    ) {
      return
    }
    // One look at the board for all rows: on a large one each look takes some milliseconds.
    const rows = readBoardFacts(board, () =>
      sections(board, actor).flatMap((area) =>
        area.checks.flatMap((row) => {
          const state = itemMark(board, area, row)
          const nobody =
            ['open', 'started', 'failed', 'ready'].includes(state) &&
            !row.waits &&
            !row.after &&
            !workersOf(board, area, row).length
          return state === 'done'
            ? []
            : [
                {
                  nobody,
                  line: `${states[state]}${nobody ? ', nobody on it' : ''} | ${oneLine(row.text)} | ${oneLine(row.id)} | `,
                  note: oneLine(
                    [row.failed, row.question, row.waits, row.progress, row.files, row.proof]
                      .filter(Boolean)
                      .join(' · ')
                  )
                }
              ]
        })
      )
    )
    // UTF-8 bytes give Codex a conservative token budget even for unusual text.
    const size = codex ? Buffer.byteLength : (text: string) => text.length
    const cap = codex ? 2500 : 10_000
    const message = messageNote(pending, cap, size)
    lastMessages.set(actor, signature)
    if (event === 'PostToolUse') lastToolReply.set(actor, now)
    const head = message ? `${message.text}\n${intro}` : intro
    const last = rows.some((row) => row.nobody) ? `\n${alone}` : ''
    const budget =
      cap - size(head) - size(last) - rows.reduce((total, row) => total + size(row.line) + 1, 0)
    const notes = rows.filter((row) => row.note).length
    if (budget < notes * size('…')) {
      return message?.text
    }
    const limit = Math.min(500, Math.floor(budget / Math.max(notes, 1)))
    const text =
      [head, ...rows.map(({ line, note }) => line + cutNote(note, size, limit))].join('\n') + last
    return text
  } catch {
    return
  }
}
