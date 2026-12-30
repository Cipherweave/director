import { tell, type Chat, type View } from './shared'

export function questionsAsked(view: View, now: number) {
  for (const n of view.board.nodes) {
    n.askedAt = n.question ? (n.askedAt ?? now) : undefined
  }
}

const time = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/** Keep the reason and time on the row so the person can decide whether to continue. */
export function recordEnd(n: Chat, reason: string, at: number) {
  n.state = 'Paused'
  n.end = at
  n.line = `${reason} (${time.format(at)})`
  tell(n, reason)
}
