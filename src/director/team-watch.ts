// Every ten seconds, for all open projects together: is memory or a plan short, can one that
// rests go on, and is there room for work nobody does. It decides nothing about the work itself.
import { sideOf, projectRoom } from './capacity'
import { pushable } from './room'
import { pushDue, type Memory } from './push'
import { setDue } from './between'
import { idleCalls, lastStep } from './edits'
import { resume } from './resume'
import { teamOf } from './preferences'
import { isHelper, running } from './task'
import { calm, tighten, took, type Helper, type Hold } from './tight'
import { fit, keepMemory, type Computer } from '../shared/agent-map/resources'
import { measure, rooms } from './usage'
import { waiting } from './starts'
import { dropCopy } from './worker-close'
import type { sessions } from './sessions'
import { add, type Chat, type View } from './shared'

type Entry = { view: View; host: ReturnType<typeof sessions> }
export const LOOK = 10000
export const GO_ON =
  'Director had paused you for a while: the computer or the plan was short. Go on with your task; check current progress before repeating any step.'

export function teamWatch(entries: () => Entry[], update: () => void) {
  let state = calm()
  let next = 0
  let busy = false
  let swept = 0
  let tidying: Promise<void> | undefined
  const memory: Memory = new Map()
  const here = (n: Chat) => !n.archived && !n.removed && !n.retired && !n.closing
  const find = (id: string) => {
    for (const e of entries()) {
      const n = e.view.board.nodes.find((x) => x.id === id)
      if (n) {
        return { ...e, n }
      }
    }
  }
  rooms.project = (id) => find(id)?.view.folder

  const helpersOf = ({ view, host }: Entry, now: number, data: Computer): Helper[] =>
    view.board.nodes
      .filter((n) => isHelper(n) && here(n) && !n.held && !n.task?.waits)
      .map((n) => ({
        id: n.id,
        agent: n.agent,
        model: n.model,
        start: n.start,
        side: sideOf(view.wsl, data),
        open: host.active(n.id),
        resting:
          host.active(n.id) &&
          !host.changing(n.id) &&
          ((n.state === 'Working' && idleCalls(n)) || (n.state === 'Idle' && !!n.ready)) &&
          !n.tasks &&
          !running(view, n),
        quick: n.state === 'Working' && now - (lastStep(n) ?? -Infinity) < LOOK,
        asks: !!n.question
      }))

  function pause(h: Hold) {
    const hit = find(h.id)
    if (!hit || !here(hit.n) || !hit.host.active(h.id) || hit.host.changing(h.id)) {
      return
    }
    const { n, host } = hit
    const cut = n.state === 'Working'
    host.close(n)
    Object.assign(n, { state: 'Paused', line: h.words, cut, rest: h })
    host.team.tell(n, `rests. ${h.words}. It goes on by itself; do not start it again.`)
  }

  async function tidy(list: Entry[]) {
    for (const { view } of list) {
      for (const n of view.board.nodes.filter((x) => x.archived && x.task?.copy)) {
        await dropCopy(view, n, undefined, 0).catch(() => undefined)
      }
    }
  }

  async function look(now: number) {
    const list = [...entries()]
    const settings = list[0]?.view.settings
    const team = teamOf(settings)
    rooms.rules = { keep: team.keep, most: team.mode === 'off' ? undefined : team.atMost }
    keepMemory(settings?.memoryFree)
    if (!list.some((e) => e.host.clients.size)) {
      return
    }
    // One at a time, and seldom: each look at a copy that stays reads much and fills the cache.
    if (!tidying && now - swept > 600000) {
      swept = now
      tidying = tidy(list).finally(() => (tidying = undefined))
    }
    const data = await measure()
    for (const n of list.flatMap((e) => e.view.board.nodes)) {
      n.run = rooms.runs.get(n.id)
    }
    const readings = new Map(
      await Promise.all(
        list.map(async ({ view }) => [view, await projectRoom(view, data)] as const)
      )
    )
    const on = team.mode === 'automatic'
    const helpers = list.flatMap((e) => helpersOf(e, now, data))
    for (const h of helpers) {
      const rest = find(h.id)?.n.rest
      if (rest && !h.open && !state.holds.some((x) => x.id === h.id)) {
        state.holds.push({ ...rest, id: h.id })
      }
    }
    const fits = (h: Helper) => {
      const view = find(h.id)?.view
      const sample = view && readings.get(view)
      return !!sample && !fit(sample, rooms.need({ ...h, project: view.folder }, now)).why
    }
    // Turned off, nothing new is paused; what rests goes on as soon as it can.
    const did = tighten(state, now, data, on ? helpers : helpers.map(awake), fits, team.keep)
    state = did.state
    did.hold.forEach(pause)
    setDue(
      (on ? did.due : []).map((due) => {
        const hold = { ...due }
        return {
          hold,
          take: () => {
            hold.at = Date.now()
            state = took(state, hold)
          },
          close: () => {
            pause(hold)
            update()
          }
        }
      })
    )
    const back = did.resume && find(did.resume)
    if (back) {
      back.n.rest = undefined
      resume(back.n, back.host, GO_ON)
    }
    if (did.tell) {
      const director = list.find((e) => e.host.clients.size)?.view.board.nodes[0]
      if (director) {
        add(director, did.tell, 'Director app')
      }
    }
    const line = list
      .flatMap((e) => waiting(e.view))
      .filter((n) => n.task!.waits!.for === 'room').length
    let later = false
    for (const { view, host } of list) {
      // Those that wait for room come before work nobody has taken.
      const room = readings.get(view)?.room ?? 0
      const due = pushDue({
        board: view.board,
        now,
        room: Math.max(0, room - line),
        mode: team.mode,
        later,
        atReserve: (n) => !pushable(data, n, team.keep),
        memory
      })
      for (const p of due) {
        host.team.hear(p.to, p.text)
        view.pushed = true
        // Two projects must not both be told about the same room.
        later = true
      }
    }
    if (did.hold.length || back || did.tell || view(list)) {
      update()
    }
  }
  const awake = (h: Helper): Helper => ({ ...h, resting: false })
  const view = (list: Entry[]) => list.some((e) => e.view.pushed && !e.view.settings?.teamTold)

  return async (now = Date.now()) => {
    if (busy || now < next) {
      return
    }
    busy = true
    next = now + LOOK
    try {
      await look(now)
    } finally {
      busy = false
    }
  }
}
