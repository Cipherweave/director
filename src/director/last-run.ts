// Why the app ended. While it runs it keeps a small file with its last sign of life; as it closes
// it writes why. A file that says nothing about an end tells the next start that it was ended
// from outside, crashed, or went down with the computer.
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { uptime } from 'node:os'
import { join } from 'node:path'
import { audit, critical } from './signals'
import { stateSaver, wholeText } from './state-saver'
import type { View } from './shared'

const BEAT = 15000
const KEEP = 3

const ENDS = {
  button: 'closed with its close button',
  window: 'its window was closed (Alt+F4, the taskbar or the installer)',
  system: 'the computer was signing out or shutting down',
  asked: 'another program asked it to stop',
  itself: 'it quit by itself'
}
export type Why = keyof typeof ENDS
type State = { agents: number; working: number; commands: number }
export type LastRun = State & {
  pid: number
  started: number
  seen: number
  trouble?: { what: string; at: number }
  end?: { why: Why; at: number }
}
export type Ending = { kind: Why | 'crash' | 'computer' | 'outside'; at: number; text: string }

const clock = (at: number) => {
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(d.getHours())}:${two(d.getMinutes())}`
}

/** What is open and at work, over all tabs. */
export function stateOf(views: View[]): State {
  const nodes = views.flatMap((v) => v.board.nodes).filter((n) => !n.archived && !n.removed)
  const agents = nodes.filter((n) => !n.helper)
  return {
    agents: agents.filter((n) => !['Paused', 'Stopped', 'Failed'].includes(n.state)).length,
    working: agents.filter((n) => n.state === 'Working').length,
    commands: nodes.filter((n) => n.helper === 'Process' || n.helper === 'Worker').length
  }
}

export function explain(last: LastRun, seen: { crash?: number; boot: number }): Ending {
  if (last.end && ENDS[last.end.why]) {
    const { why, at } = last.end
    return {
      kind: why,
      at,
      text: why === 'itself' ? `Director quit by itself at ${clock(at)}.` : ''
    }
  }
  const at = last.seen
  const kind =
    seen.crash && seen.crash >= at - 1000 ? 'crash' : seen.boot > at ? 'computer' : 'outside'
  const what = {
    crash: `Director crashed at about ${clock(at)}.`,
    computer: `The computer went off while Director was open, at about ${clock(at)}.`,
    outside: `Director was ended from outside at about ${clock(at)}.`
  }[kind]
  const busy = last.working
    ? ` ${last.working} agent${last.working === 1 ? ' was' : 's were'} working.`
    : ''
  return { kind, at, text: what + busy }
}

const read = (file: string): LastRun | undefined => {
  try {
    const last = JSON.parse(readFileSync(file, 'utf8'))
    return Number.isFinite(last?.seen) ? last : undefined
  } catch {
    return undefined
  }
}

/** The newest crash file; older ones than the last few are removed. */
export function newestCrash(folder: string) {
  try {
    const found = readdirSync(folder, { recursive: true })
      .map(String)
      .filter((name) => name.endsWith('.dmp'))
      .map((name) => ({ path: join(folder, name), at: statSync(join(folder, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
    found.slice(KEEP).forEach((f) => rmSync(f.path, { force: true }))
    return found[0]?.at
  } catch {
    return undefined
  }
}

/** When the app itself last ended: whoever was at work then stopped at that moment. */
let ended: number | undefined
export const lastClosed = () => ended

export function lastRun(
  root: string,
  crashes: string,
  now = () => Date.now(),
  boot = () => Date.now() - uptime() * 1000
) {
  const file = join(root, 'last-run.json')
  const last = read(file)
  const ending = last && explain(last, { crash: newestCrash(crashes), boot: boot() })
  ended = ending?.at
  if (ending?.kind === 'crash') critical('main crash', 'last-run')
  if (last && ending) {
    const why = last.end ? ENDS[last.end.why] : ending.text
    audit(
      `last run ended ${new Date(ending.at).toISOString()}: ${why} | open ${last.agents}, working ${last.working}, background commands ${last.commands}${last.trouble ? ` | trouble before it: ${last.trouble.what}` : ''}`
    )
  }
  let state: () => State = () => ({ agents: 0, working: 0, commands: 0 })
  let mine: LastRun = { pid: process.pid, started: now(), seen: now(), ...state() }
  const saver = stateSaver(
    wholeText(file, () => JSON.stringify(mine)),
    { wait: 0 }
  )
  const write = saver.request
  let closed: Promise<void> | undefined
  function beat() {
    if (!mine.end) {
      mine = { ...mine, seen: now(), ...state() }
      write()
    }
  }
  write()
  const timer = setInterval(beat, BEAT)
  timer.unref()
  return {
    ending,
    isClosing: () => !!mine.end,
    beat,
    settled: saver.idle,
    follow(next: () => State) {
      state = next
      beat()
    },
    trouble(what: string) {
      mine.trouble = { what: what.slice(0, 200), at: now() }
      audit(`trouble: ${what}`)
      beat()
    },
    /** The first reason counts: whatever follows it is only the way out. */
    closing(why: Why) {
      if (mine.end) {
        return closed
      }
      beat()
      clearInterval(timer)
      mine.end = { why, at: now() }
      closed = saver.close().catch(() => {})
      audit(`Director ends: ${ENDS[why]}`)
      return closed
    }
  }
}
