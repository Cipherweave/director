// A heavy step ended and nobody waited for it: the agent that started it hears that once, as an
// ordinary message, when it rests. Whoever does not hear it stands in signals.log with the reason.
import { untagged } from './quoted'
import { newEnds, takeEnd, type StepEnd } from '../main/memory/heavy-steps'
import { handedIn, isHelper } from './task'
import { rests } from './wake-idle'
import type { Chat } from './shared'

type Host = {
  /** Its program runs and is not being replaced. */
  open: (id: string) => boolean
  say: (n: Chat, text: string, from?: string) => unknown
  log: (line: string) => void
  /** Resolves once the state of now is in the file. */
  saved: () => Promise<void>
  /** Whether its saved chat shows this line since then. Undefined when that cannot be read. */
  shown: (n: Chat, line: string, at: number) => Promise<boolean | undefined>
}
const started = Date.now()
/** Each tab looks for its own agents first. */
const NOBODY = 30000
const KNOWN = 200
const TRIES = 8
/** Between two tries: 2 s, 4 s, 8 s ... at most a minute. */
const pause = (tries: number) => Math.min(1000 * 2 ** tries, 60000)
/**
 * How far this run of the app is with an end it set out to say. One with `out` that is not in here
 * is from a run that was killed: only the chat knows whether it was said.
 */
type Going = { go?: boolean; drop?: string; tries: number; after: number }
const going = new Map<string, Going>()
/** What say() refuses with before anything was typed. After any other error it may stand there. */
const REFUSED = [
  'Check the prompt in Terminal before sending.',
  'Check the text in Terminal. Nothing was typed.',
  'Open Terminal for multiline input without bracketed paste.',
  'Fifty messages are waiting already.'
]

/** The person's local time, as in Chat; with the day when that is another one. */
function clock(at: number, now: number) {
  const then = new Date(at)
  const time = then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const day =
    then.toDateString() === new Date(now).toDateString()
      ? ''
      : ` on ${then.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
  // Some versions put a narrow space before PM: this is typed into a terminal and looked for later.
  return `${time}${day}`.replace(/\s/g, ' ')
}
export const endText = (e: StepEnd, now: number) =>
  // As it is typed: the same line is looked for in its chat after a restart.
  untagged(
    `The heavy step "${e.name}" has ended at ${clock(e.at, now)}: ${e.passed ? 'passed' : 'failed'}.${e.log ? ` Log: "${e.log}"` : ''}`
  )

/** When it joined the queue: its id is that moment in nanoseconds (Place in heavy_queue.go). */
const joined = (e: StepEnd) => Number(e.id) / 1e6
/** Its session was cut off with this step in it, and the note about that already names it. */
const cutOff = (n: Chat, e: StepEnd) =>
  !e.passed &&
  !!n.stepsCut &&
  joined(e) <= n.stepsCut.at &&
  // Saved by a version that kept whole lines: nothing is known of them here.
  !!n.stepsCut.programs?.includes(e.name.split(' ')[0].toLowerCase())

function nobody(n: Chat, e: StepEnd) {
  if (n.archived || n.removed || n.closing || n.retired) {
    return 'its agent is closed'
  }
  if (!n.callers?.includes(e.owner)) {
    return 'its agent was replaced'
  }
  if (isHelper(n) && handedIn(n)) {
    return 'its agent has handed in'
  }
}

/** True when something changed that is to be saved. */
export function tellEnds(nodes: Chat[], host: Host, now: number) {
  const { open, say, log } = host
  let changed = false
  const lost = (e: StepEnd, why: string) =>
    log(`heavy step ${e.name} (${e.id}) ${e.passed ? 'passed' : 'failed'}, not told: ${why}`)
  for (const { seen, taken: _, ...e } of newEnds()) {
    const n = nodes.find((x) => x.callers?.includes(e.owner))
    if (!n) {
      if (now - seen >= NOBODY) {
        takeEnd(e.id)
        // From before this start: that was written down then, or is another installation's.
        if (e.at >= started) {
          lost(e, 'no agent here started it')
        }
      }
      continue
    }
    takeEnd(e.id)
    if (n.stepsKnown?.includes(e.id)) {
      continue
    }
    n.stepsKnown = [...(n.stepsKnown ?? []), e.id].slice(-KNOWN)
    changed = true
    if (cutOff(n, e)) {
      lost(e, 'told as cut off')
    } else {
      // An agent at work hears it when it next rests.
      n.stepEnds = [...(n.stepEnds ?? []), e]
    }
  }
  for (const n of nodes) {
    if (!n.stepEnds) {
      continue
    }
    const drop = (gone: StepEnd[]) => {
      gone.forEach((e) => going.delete(e.id))
      const left = n.stepEnds?.filter((e) => !gone.includes(e))
      n.stepEnds = left?.length ? left : undefined
      changed ||= !!gone.length
    }
    drop(
      n.stepEnds.filter((e) => {
        const why = nobody(n, e) ?? going.get(e.id)?.drop
        if (why) {
          lost(e, why)
        }
        return why
      })
    )
    const ready =
      !n.restored && !n.cut && (!n.interactive || !!n.ready) && open(n.id) && rests(n, now)
    if (!ready || !n.stepEnds) {
      continue
    }
    for (const e of n.stepEnds) {
      changed = prepare(n, e, host, now) || changed
    }
    const due = n.stepEnds
      .filter((e) => {
        const g = going.get(e.id)
        return g?.go && now >= g.after
      })
      // Few enough to read. The others come when it next rests.
      .slice(0, 10)
    if (!due.length) {
      continue
    }
    try {
      say(n, due.map((e) => e.out!.line).join('\n'), 'Director app')
      drop(due)
    } catch (error) {
      const again = error instanceof Error && REFUSED.includes(error.message)
      for (const e of due) {
        const g = going.get(e.id)!
        g.tries++
        g.after = now + pause(g.tries)
      }
      const over = due.filter((e) => !again || going.get(e.id)!.tries >= TRIES)
      over.forEach((e) => lost(e, String(error)))
      drop(over)
    }
  }
  return changed
}

/**
 * That it is about to be said is in the file before it is said, so an app that is killed in between
 * neither says it twice nor forgets it. True when something changed that is to be saved.
 */
function prepare(n: Chat, e: StepEnd, { saved, shown }: Host, now: number) {
  if (going.has(e.id)) {
    return false
  }
  const g: Going = { tries: 0, after: 0 }
  going.set(e.id, g)
  if (!e.out) {
    e.out = { at: now, line: endText(e, now) }
    void saved().then(() => (g.go = true))
    return true
  }
  const { line, at } = e.out
  void shown(n, line, at)
    .catch(() => undefined)
    .then((seen) => {
      g.go = seen === false
      if (seen !== false) {
        g.drop = seen ? 'its chat shows it already' : 'the app was stopped while it said it'
      }
    })
  return false
}
