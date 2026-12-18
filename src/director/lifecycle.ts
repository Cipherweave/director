import type { BrowserWindow } from 'electron'
import { helperError } from './commands'
import { checkStart, CapacityError } from './capacity'
import { known, effortFor, type View, type Chat, type Plan, type Command } from './shared'
import { measure } from './usage'
import { makeChat, type sessions } from './sessions'

const show = (n?: number) => (n == null ? 'unavailable' : `${n.toFixed(1)}%`)
export function lifecycle(
  view: View,
  host: ReturnType<typeof sessions>,
  update: () => void,
  preview: () => void,
  win: BrowserWindow
) {
  let resumeId: string | undefined
  async function prepare(c: Command) {
    if (view.terminal || !view.folder || (view.board.nodes.length && !view.draft)) {
      return
    }
    const old = view.board.nodes[0]
    if (!old || c.action !== 'warm') {
      resumeId =
        c.action === 'warm' &&
        c.agent === 'claude' &&
        c.text &&
        /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(c.text)
          ? c.text
          : undefined
    }
    const pref = c.agent ? c : (old ?? view.preference)
    const agent =
      pref?.agent && view.available.includes(pref.agent) ? pref.agent : view.available[0]
    if (!agent) {
      return
    }
    const model = pref?.agent === agent ? (pref.model ?? '') : known[agent][0].id
    const director = old ?? makeChat('Director', agent, model)
    if (!old) {
      director.interactive = view.settings?.realTerminal !== false
    }
    if (old) {
      host.close(old)
    } else {
      view.board.nodes.push(director)
    }
    Object.assign(director, {
      agent,
      model,
      effort: effortFor(model, agent, pref?.effort),
      conversation: resumeId,
      state: 'Starting',
      line: 'Opening terminal',
      restored: false
    })
    view.draft = true
    view.blocked = undefined
    view.launchError = undefined
    view.preference = { agent, model, effort: effortFor(model, agent, pref?.effort) }
    view.selected = director.id
    preview()
    try {
      await host.preflight()
      await checkStart(c.force || view.settings?.force)
      if (win.isDestroyed()) {
        return
      }
      if (director.conversation) {
        director.interactive = true
        view.draft = false
      }
      host.launch(director, '', !!director.conversation)
    } catch (err) {
      view.draft = true
      director.state = 'Failed'
      if (err instanceof CapacityError) {
        view.blocked = err.message
        director.line = view.blocked
      } else {
        view.launchError =
          err instanceof Error && err.message === helperError
            ? helperError
            : 'The program could not start.'
        director.line = view.launchError
      }
    }
  }
  function eligible(n: Chat, delay: number) {
    const now = Date.now()
    if (
      n === view.board.nodes[0] ||
      n.wake ||
      (n.interactive && !n.ready) ||
      n.pending ||
      n.writing ||
      n.restored ||
      !n.parent ||
      n.kept ||
      n.closing ||
      (n.tasks ?? 0) > 0 ||
      n.id === view.selected ||
      n.archived ||
      n.retired ||
      n.question ||
      host.changing(n.id) ||
      n.state !== 'Done' ||
      !n.end ||
      now - n.end < delay
    ) {
      return false
    }
    if (view.board.nodes.some((c) => c.parent === n.id && !c.archived)) {
      return false
    }
    return view.board.areas.every((a) =>
      a.checks.every(
        (t) =>
          (a.manager !== n.id && t.assignee !== n.id) ||
          (t.state === 'done' && !!t.completed && now - t.completed >= delay)
      )
    )
  }
  function retire(n: Chat) {
    if (!eligible(n, 0)) {
      return
    }
    host.close(n)
    n.retired = true
    update()
    setTimeout(() => {
      n.retired = false
      if (eligible(n, 0)) {
        n.archived = true
      }
      update()
    }, 580)
  }
  function sweep() {
    host.team.tick()
    for (const n of view.board.nodes) {
      if (view.plan && !view.plan.done && view.plan.eligible.includes(n.session!)) {
        continue
      }
      if (eligible(n, 60000)) {
        retire(n)
      }
    }
  }
  const current = (plan: Plan) => view.plan === plan && !plan.done
  function setStep(plan: Plan, step: string) {
    plan.step = step
    const speed = view.board.nodes.find((n) => n.id === plan.id)
    if (speed) {
      speed.line = step
      if (plan.done) {
        speed.state = 'Done'
        speed.end = Date.now()
      }
    }
    update()
  }
  function stop() {
    const plan = view.plan
    if (!plan || plan.done) {
      return
    }
    plan.done = true
    plan.ready = false
    setStep(plan, 'Speed stopped')
  }
  async function finish(plan: Plan, released: number) {
    await new Promise((r) => setTimeout(r, 2200))
    if (!current(plan)) {
      return
    }
    const after = await measure()
    if (!current(plan) || !plan.before) {
      return
    }
    const before = plan.before.memory
    const memory = after.memory
    const comparable = before && memory && before.total === memory.total
    const freed = comparable ? (memory.free - before.free) / 1073741824 : 0
    const details = [
      memory ? `${(memory.free / 1073741824).toFixed(1)} GB available` : '',
      after.disk ? `${(after.disk.free / 1073741824).toFixed(1)} GB disk space free` : '',
      after.cpu != null ? `CPU ${show(after.cpu)}` : ''
    ]
      .filter(Boolean)
      .join(' · ')
    const result =
      released === 0
        ? 'Nothing to free. No finished agents available.'
        : [
            freed >= 0.05 ? `Freed ${freed.toFixed(1)} GB. ` : '',
            `Closed ${released} finished ${released === 1 ? 'agent' : 'agents'}.`
          ].join('')
    plan.done = true
    view.board.nodes[0].messages.push({
      from: 'Speed',
      text: result,
      speed: details || 'No readings available',
      at: Date.now()
    })
    setStep(plan, 'Check complete')
  }
  async function optimize() {
    if (view.plan && !view.plan.done) {
      return
    }
    const director = view.board.nodes[0]
    const speed = makeChat('Speed', director.agent, 'Local', director)
    speed.state = 'Working'
    speed.line = 'Checking resources'
    speed.helper = 'Speed'
    view.board.nodes.push(speed)
    const plan: Plan = { id: speed.id, step: speed.line, ready: false, eligible: [] }
    view.plan = plan
    update()
    const data = await measure()
    if (!current(plan)) {
      return
    }
    plan.before = data
    plan.eligible = view.board.nodes
      .filter((n) => eligible(n, 0) && host.active(n.id))
      .map((n) => n.session!)
    if (plan.eligible.length) {
      plan.ready = true
      setStep(plan, 'Waiting for approval in Director chat')
    } else {
      setStep(plan, 'No finished sessions to release. Measuring again')
      await finish(plan, 0)
    }
  }
  async function approve() {
    const plan = view.plan
    if (!plan?.ready || plan.done) {
      return
    }
    plan.ready = false
    const nodes = view.board.nodes.filter(
      (n) => plan.eligible.includes(n.session!) && eligible(n, 0) && host.active(n.id)
    )
    for (const n of nodes) {
      retire(n)
    }
    setStep(plan, 'Measuring the change')
    await finish(plan, nodes.length)
  }
  return {
    prepare,
    sweep,
    stop,
    approve,
    optimize,
    select: (id: string) => {
      view.selected = id
    }
  }
}
