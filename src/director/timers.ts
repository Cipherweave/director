// The timers a person or the Director set on an agent: their message goes out when it is due.
import { tell, type Chat, type View } from './shared'

export function timers(
  view: View,
  changing: (id: string) => boolean,
  say: (n: Chat, text: string, from?: string) => unknown,
  update: () => void
) {
  for (const n of view.board.nodes) {
    if (
      (n.interactive && !n.ready) ||
      n.restored ||
      n.state === 'Paused' ||
      !n.kept ||
      n.closing ||
      !n.wake ||
      n.wake.at > Date.now() ||
      n.state === 'Working' ||
      n.question ||
      changing(n.id)
    ) {
      continue
    }
    const { text, left, interval } = n.wake
    n.wake =
      left && left > 1 && interval
        ? { text, left: left - 1, interval, at: Date.now() + interval }
        : undefined
    try {
      say(n, text, 'Timer')
    } catch {
      n.wake = undefined
      tell(n, 'Could not continue this task, try again.')
      update()
    }
  }
}
