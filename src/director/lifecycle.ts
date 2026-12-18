import { add, type Chat, type View, type Plan } from './shared'
import { measure } from './usage'
import { makeChat, type sessions } from './sessions'
import { percent } from '../shared/agent-map/resources'

const show = (n?: number) => (n == null ? 'unavailable' : `${n.toFixed(1)}%`)
export function lifecycle(view: View, host: ReturnType<typeof sessions>, update: () => void) {
  let selected = view.selected ?? ''
  function eligible(n: Chat, delay: number) {
    const now = Date.now()
    if (
      n.restored ||
      !n.parent ||
      n.kept ||
      n.closing ||
      (n.tasks ?? 0) > 0 ||
      n.id === selected ||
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
    const differences = []
    for (const name of ['memory', 'disk'] as const) {
      const a = plan.before[name],
        b = after[name]
      if (a && b && a.total === b.total) {
        differences.push(`${name} free ${Math.round((b.free - a.free) / 1048576)} MiB change`)
      }
    }
    if (plan.before.cpu != null && after.cpu != null) {
      differences.push(`CPU ${show(plan.before.cpu)} to ${show(after.cpu)}`)
    }
    plan.done = true
    const result = `Released ${released} finished ${released === 1 ? 'agent' : 'agents'}. ${differences.join(' · ') || 'No comparable readings'}`
    add(view.board.nodes[0], result, 'Director')
    setStep(plan, result)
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
    for (const n of view.board.nodes) {
      if (n.helper === 'Speed' && n.state === 'Done' && n.id !== selected) {
        n.archived = true
      }
    }
    view.board.nodes.push(speed)
    const plan: Plan = { id: speed.id, step: speed.line, ready: false, eligible: [] }
    view.plan = plan
    add(director, 'Speed started checking this run.', 'Director')
    update()
    const data = await measure()
    if (!current(plan)) {
      return
    }
    plan.before = data
    const info = `Memory ${show(percent(data.memory))} · CPU ${show(data.cpu)} · disk ${show(percent(data.disk))}\n${data.agents.map((a) => `${a.name} · ${Math.round(a.memory / 1048576)} MiB · CPU ${show(a.cpu)}`).join('\n')}`
    add(speed, info)
    add(director, info, 'Speed')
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
    sweep,
    stop,
    approve,
    optimize,
    select: (id: string) => {
      view.selected = selected = id
    }
  }
}
