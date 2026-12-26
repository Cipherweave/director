import { CONTINUE } from './resume'
import { queueNews } from './news'
import type { Chat } from './shared'

const HEAD =
  'These ran in the background for you and were cut off. They are not running now and will not report:'
const TAIL = 'Check what each one left behind before you start it again.'

/** Old queues have display names, so do not guess when a real agent has the app's name. */
export function separateCutOff(n: Chat, nodes: Chat[]) {
  // Looked for first: a board can have tens of thousands of agents, and hardly any such message.
  const old = [...(n.queued ?? []), n.outgoing].some((entry) => entry?.from === 'Director app')
  if (!old || nodes.some((x) => x.name === 'Director app')) {
    return
  }
  const split = <T extends { from: string; text: string }>(entry: T): T | undefined => {
    if (entry.from !== 'Director app') {
      return entry
    }
    const prefix = entry.text.startsWith(`${CONTINUE}\n\n`) ? `${CONTINUE}\n\n` : ''
    const report = entry.text.slice(prefix.length)
    const lines = report.split('\n')
    if (
      lines[0] !== HEAD ||
      lines.at(-1) !== TAIL ||
      lines.length < 3 ||
      !lines.slice(1, -1).every((line) => line.startsWith('- '))
    ) {
      return entry
    }
    queueNews(n, report)
    return prefix ? { ...entry, text: CONTINUE } : undefined
  }
  n.queued = n.queued?.flatMap((entry) => {
    const kept = split(entry)
    return kept ? [kept] : []
  })
  if (!n.queued?.length) {
    n.queued = undefined
  }
  if (n.outgoing) {
    n.outgoing = split(n.outgoing)
  }
}
