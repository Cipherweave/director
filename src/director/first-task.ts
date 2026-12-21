// A started agent works only when its program has taken its task. One that did not within half a
// minute, whatever the reason, is opened once more with the same task: its chat is still empty, so
// nothing can be done twice. If that does not help either, its parent hears it.
import type { Chat } from './shared'

const WAIT = 30000
/** A program that has shown no prompt yet may just be slow on a busy computer. */
const SLOW = 90000

type Act = { again: (n: Chat, text: string) => void; tell: (n: Chat, text: string) => void }

export function firstTasks(nodes: Chat[], now: number, act: Act) {
  for (const n of nodes) {
    const f = n.first
    if (!f || n.deferred) {
      continue
    }
    if (n.archived || n.closing || n.held || n.state === 'Paused') {
      n.first = undefined
      continue
    }
    if (n.question) {
      // It asks something first, and the parent is told of that: the wait starts after the answer.
      f.at = now
      continue
    }
    if (now - f.at < (n.ready || n.outgoing?.failed ? WAIT : SLOW)) {
      continue
    }
    if (!f.again) {
      f.again = true
      f.at = now
      act.again(n, f.text)
    } else if (!f.told) {
      f.told = true
      n.line = 'Did not take its task'
      act.tell(
        n,
        'was started twice and did not take its task. Look at its terminal, or stop it and start another.'
      )
    }
  }
}
