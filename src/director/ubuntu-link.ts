// When Windows loses the connection to Ubuntu, every agent in it ends at once. That is no fault of
// the agents: the app says what happened, tries again with growing pauses, and opens each of them
// with its own chat. What the person paused, closed or continued meanwhile is left alone.
import { audit, critical } from './signals'
import { wake } from './resume'
import type { Chat, View } from './shared'

export const LOST = 'Ubuntu stopped answering. Director is connecting again.'
export const AWAY = 'Ubuntu does not answer yet. Director is trying again.'
export const KEEPS = 'The connection to Ubuntu broke several times.'
export const backNote = (count: number) =>
  `Ubuntu answers again. ${count} agent${count === 1 ? '' : 's'} open again.`

/** All that end together are looked at together. */
const TOGETHER = 1500
const PAUSES = [1000, 2000, 5000, 10000, 20000, 30000, 60000]
/** One after the other: many new connections at the same moment are what fails first. */
const BETWEEN = 700
const SOON = 120000
const STRIKES = 3

export type Tab = {
  view: View
  /** Fails while Ubuntu does not answer. */
  connect: () => Promise<void>
  launch: (n: Chat, text: string, returning?: boolean) => void
  update: () => void
  /** It ended for a reason of its own after all. */
  ended: (n: Chat, reason: string) => void
}
/** silent: its host went without a word. killed: something outside ended the program. */
export type How = 'silent' | 'killed'
type Lost = { tab: Tab; n: Chat; how: How; reason: string }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function ubuntuLink(wait: (ms: number) => Promise<void> = sleep, now = () => Date.now()) {
  let lost: Lost[] = []
  const shut = new Map<Tab, () => void>()
  const back = new WeakMap<Chat, { at: number; count: number }>()
  let running = false

  const waits = ({ tab, n }: Lost) =>
    tab.view.board.nodes.includes(n) &&
    n.state === 'Paused' &&
    !n.held &&
    !n.restored &&
    !n.archived &&
    !n.removed &&
    !n.closing
  const tabs = () => {
    lost = lost.filter(waits)
    return [...new Set([...shut.keys(), ...lost.map((x) => x.tab)])]
  }

  async function reopen(tab: Tab) {
    let count = 0
    for (const entry of lost.filter((x) => x.tab === tab)) {
      lost = lost.filter((x) => x !== entry)
      const { n } = entry
      if (!waits(entry)) {
        continue
      }
      const last = back.get(n)
      const strikes = last && now() - last.at < SOON ? last.count + 1 : 1
      back.set(n, { at: now(), count: strikes })
      if (strikes > STRIKES) {
        n.line = KEEPS
        tab.update()
        continue
      }
      count += wake([n], tab, tab.update)
      await wait(BETWEEN)
    }
    return count
  }

  async function run() {
    await wait(TOGETHER)
    if (!shut.size && lost.length === 1) {
      const [one] = lost
      // One alone, while Ubuntu answers, ended for a reason of its own: it stays paused.
      const alone =
        one.how === 'killed' ||
        (await one.tab.connect().then(
          () => true,
          () => false
        ))
      if (alone && !shut.size && lost.length === 1 && lost[0] === one && waits(one)) {
        lost = []
        one.tab.ended(one.n, one.reason)
        one.tab.update()
        return
      }
    }
    if (lost.length) {
      audit(`connection to Ubuntu lost: ${lost.length} agents ended together`)
    }
    for (let i = 0; tabs().length; i++) {
      for (const { n } of lost) {
        n.line = LOST
        n.terminalIssue = undefined
      }
      for (const tab of tabs()) {
        tab.view.setupNotice = LOST
        tab.update()
      }
      await wait(PAUSES[Math.min(i, PAUSES.length - 1)])
      for (const tab of tabs()) {
        try {
          await tab.connect()
        } catch (err) {
          audit(`Ubuntu does not answer, try ${i + 1}: ${err instanceof Error ? err.message : err}`)
          critical('helper failed', 'ubuntu-link', err)
          continue
        }
        const then = shut.get(tab)
        shut.delete(tab)
        const count = await reopen(tab)
        audit(`Ubuntu answers again, ${count} agents continued`)
        tab.view.setupNotice = count ? backNote(count) : undefined
        tab.update()
        then?.()
      }
    }
  }
  function go() {
    if (!running) {
      running = true
      void run().finally(() => {
        running = false
        if (tabs().length) {
          go()
        }
      })
    }
  }
  return {
    /** An agent in Ubuntu is gone. It is paused already. */
    lost(tab: Tab, n: Chat, how: How, reason: string) {
      n.restored = false
      lost.push({ tab, n, how, reason })
      go()
    },
    /** A tab that could not reach Ubuntu as the app started, and what to do once it can. */
    unreachable(tab: Tab, then: () => void) {
      shut.set(tab, then)
      go()
    },
    /** The tab or the app closes. */
    drop(view: View) {
      lost = lost.filter((x) => x.tab.view !== view)
      shut.forEach((_, tab) => tab.view === view && shut.delete(tab))
    }
  }
}
export const link = ubuntuLink()
