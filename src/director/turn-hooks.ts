// Facts arrive through a running turn's hook, never by typing into an idle agent's prompt.
import { left, newItems } from './open-work'
import { HEAD, teamNote } from './team-note'
import { again, newsLines, owe } from './receipts'
import { turnNote } from './turn-note'
import { newsForHook } from './news'
import type { Hook } from './program-events'
import type { Board, Chat } from './shared'

export function turnHooks(board: Board, n: Chat, update: () => void = () => {}) {
  let known = new Set(left(board, n).map((c) => c.id))
  let sending = false
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join('\n\n') || undefined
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
  return {
    start: (f: Hook) => {
      if (n.reloading) {
        return
      }
      known = new Set(left(board, n).map((c) => c.id))
      return join(news(f), lines(f), turnNote(board, n))
    },
    step: (f: Hook) => {
      if (n.reloading) {
        return
      }
      return join(news(f), lines(f), newItems(board, n, known))
    }
  }
}
