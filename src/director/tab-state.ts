import { hiddenLaunch } from './data-root'
import { windowBoard } from './window-view'
import { product } from './channel'
import { root } from './runtime'
import { currentLimits } from './usage'
import type { View } from './shared'
import { shown } from './writer'
import { Notification } from 'electron'
import type { Preferences } from './preferences'
import type { Entry } from './workspace'
export function describe(e: Entry) {
  const { board, terminal, folder } = e.view
  const nodes = board.nodes.filter((n) => !n.archived)
  const waiting = nodes.some((n) => n.question || n.state === 'Waiting for you')
  const count = nodes.filter((n) => e.host.active(n.id) || e.host.changing(n.id)).length
  const reloading = nodes.some((n) => !!n.reloading)
  const working = reloading || nodes.some((n) => n.state === 'Working' || e.host.changing(n.id))
  return {
    id: e.view.board.run,
    title: nodes[0]?.messages
      .find((m) => m.from === 'You' && shown(m, ''))
      ?.text.trim()
      .split(/\s+/)
      .slice(0, 6)
      .join(' '),
    folder,
    terminal,
    attention: nodes.some((n) => n.interactive && n.state === 'Waiting for you'),
    live: !!e.shell,
    reloading,
    count,
    agent: nodes[0]?.agent,
    state: waiting ? 'Waiting for you' : working ? 'Working' : (nodes[0]?.state ?? 'Idle')
  }
}

export function notify(list: Entry[], settings: Preferences, notices: Map<string, string>) {
  const events = []
  for (const e of list) {
    if (e.view.terminal) {
      continue
    }
    const t = describe(e)
    const before = notices.get(t.id)
    notices.set(t.id, t.state)
    if (before && before !== t.state && t.state === 'Waiting for you' && settings.waiting) {
      events.push('An agent is waiting for you')
    }
    if (
      before === 'Working' &&
      t.state === 'Idle' &&
      settings.done &&
      e.view.board.nodes.every((n) => n.archived || ['Done', 'Idle'].includes(n.state)) &&
      e.view.board.areas.every((a) => a.checks.every((q) => q.state === 'done'))
    ) {
      events.push('Everything is done')
    }
  }
  for (const body of new Set(events)) {
    if (!hiddenLaunch() && Notification.isSupported()) {
      new Notification({ title: product, body }).show()
    }
  }
  return events
}
export function renderView(
  entry: Entry,
  list: Entry[],
  active: string,
  recent: string[],
  quotas: View['quotas'],
  window = false
) {
  const v = entry.view
  return {
    ...v,
    board: window ? windowBoard(v) : v.board,
    dataPath: root,
    screens: list.flatMap((e) => e.view.board.nodes.flatMap((n) => (n.screen ? [n.screen] : []))),
    tabs: list.map(describe),
    active,
    recent,
    quotas,
    windowsLeft: currentLimits()
  }
}
