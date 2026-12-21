// Facts arrive through a running turn's hook, never by typing into an idle agent's prompt.
import { nudge } from './checklist'
import { left, newItems } from './open-work'
import { keeps } from './keep-list'
import { teamNote } from './team-note'
import { turnNote } from './turn-note'
import { newsForHook } from './news'
import type { Hook } from './program-events'
import type { Board, Chat, View } from './shared'

export function turnHooks(
  board: Board,
  n: Chat,
  update: () => void = () => {},
  view?: Pick<View, 'settings'>
) {
  const kept = () => !!view && keeps(view)
  let known = new Set(left(board, n).map((c) => c.id))
  let sending = false
  const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join('\n\n') || undefined
  function lines(f: Hook) {
    if (!f.delivered || f.agent_id || sending) {
      return
    }
    const note = teamNote(board, n, Date.now())
    if (!note) {
      return
    }
    sending = true
    f.delivered((sent) => {
      sending = false
      if (sent) {
        note.read()
        update()
      }
    })
    return note.text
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
      return join(news(f), lines(f), turnNote(board, n, kept()))
    },
    step: (f: Hook) => {
      if (n.reloading) {
        return
      }
      return join(
        news(f),
        lines(f),
        newItems(board, n, known, kept()),
        kept() ? undefined : nudge(board, n, Date.now())
      )
    }
  }
}
