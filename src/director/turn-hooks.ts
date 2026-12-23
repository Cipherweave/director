// Facts arrive through a running turn's hook, never by typing into an idle agent's prompt.
import { HEAD, teamNote } from './team-note'
import { again, newsLines, owe } from './receipts'
import { newsForHook } from './news'
import type { Hook } from './program-events'
import type { Board, Chat } from './shared'

export function turnHooks(board: Board, n: Chat, update: () => void = () => {}) {
  let sending = false
  function lines(f: Hook) {
    if (!f.delivered || f.agent_id || sending) {
      return
    }
    const note = teamNote(board, n, Date.now())
    const missed = again(n)
    if (!note && !missed) {
      return
    }
    sending = true
    f.delivered((sent) => {
      sending = false
      if (sent) {
        missed?.sent()
        if (note) {
          owe(n, newsLines(note.text), Date.now(), note.marks)
        }
        update()
      }
    })
    return [missed && [HEAD, ...missed.lines].join('\n'), note?.text].filter(Boolean).join('\n\n')
  }
  function news(f: Hook) {
    return !f.agent_id && f.delivered ? newsForHook(n, update, f.delivered) : undefined
  }
  const heard = (f: Hook) =>
    n.reloading ? undefined : [news(f), lines(f)].filter(Boolean).join('\n\n') || undefined
  return { start: heard, step: heard }
}
