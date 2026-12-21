import { shell } from 'electron'
import type { Chat, Command, View } from './shared'
import type { sessions } from './sessions'
import { makeChat } from './workers'
import { approval, finishedHelper } from './optimize-policy'
import { observeComputer, trimDisk, updates, type UpdateFile } from './optimize-read'
import { conclusion, facts, suggestions, trimPossible, type Plan } from './optimize-report'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export function optimizer(
  view: View,
  host: ReturnType<typeof sessions>,
  update: () => void,
  eligible: (n: Chat, delay: number) => boolean
) {
  let files: UpdateFile[] = []
  const finishedAt = new Map<string, number | undefined>()
  const current = (plan: Plan) => view.plan === plan && !plan.done
  const canClose = (n: Chat) => finishedHelper(view, n) && eligible(n, 0) && host.active(n.id)
  function step(plan: Plan, line: string, done = false) {
    plan.step = line
    plan.done = done
    if (done) {
      plan.ready = false
    }
    const speed = view.board.nodes.find((n) => n.id === plan.id)
    if (speed) {
      speed.line = line
      if (done) {
        speed.state = 'Done'
        speed.end = Date.now()
      }
    }
    update()
  }
  function stop() {
    const plan = view.plan
    if (plan && !plan.done) {
      step(
        plan,
        plan.outcome
          ? 'Stopped measuring. An approved action may have already run.'
          : 'Check stopped',
        true
      )
    }
  }
  function complete(plan: Plan, acted = false) {
    const result = conclusion(plan.readings[2], plan.after, acted)
    plan.result = result
    const text = [plan.outcome, result].filter(Boolean).join(' ')
    const details = [plan.readings[2], plan.after].flatMap((r, i) =>
      r ? [[i ? 'After' : 'Before', ...facts(r).rows.map((row) => row.join(' '))].join(' · ')] : []
    )
    view.board.nodes[0]?.messages.push({
      from: 'Speed',
      text,
      speed: details.join(' / '),
      at: Date.now()
    })
    step(plan, 'Check complete', true)
  }
  async function check(plan: Plan) {
    const start = Date.now()
    const preview = updates(view.version).catch(() => {
      plan.issue = 'Director could not verify the update cache. No files will be removed.'
      return []
    })
    for (let i = 0; i < 3; i++) {
      if (i) {
        await wait(Math.max(0, start + i * 5000 - Date.now()))
      }
      if (!current(plan)) {
        return
      }
      step(plan, `Reading ${i + 1} of 3`)
      const reading = await observeComputer(i === 2)
      if (!current(plan)) {
        return
      }
      plan.readings.push(reading)
    }
    const list = await preview
    if (!current(plan)) {
      return
    }
    files = list
    plan.cleanup = list.reduce((s, f) => s + f.Bytes, 0)
    finishedAt.clear()
    for (const n of view.board.nodes.filter(canClose)) {
      finishedAt.set(n.session!, n.end)
    }
    plan.eligible = [...finishedAt.keys()]
    if (plan.eligible.length || plan.cleanup || trimPossible(plan.readings[2])) {
      plan.ready = true
      step(plan, 'Ready for review')
    } else {
      complete(plan)
    }
  }
  function optimize() {
    if (view.plan && !view.plan.done) {
      return
    }
    const director = view.board.nodes[0]
    if (!director) {
      return
    }
    const speed = makeChat('Speed', director.agent, 'Local', director)
    speed.state = 'Working'
    speed.helper = 'Speed'
    view.board.nodes.push(speed)
    const plan: Plan = {
      id: speed.id,
      step: 'Checking resources',
      ready: false,
      eligible: [],
      readings: []
    }
    view.plan = plan
    void check(plan).catch(() => {
      if (current(plan)) {
        step(plan, 'Could not read the computer. Try again.', true)
      }
    })
  }
  async function perform(plan: Plan, action: NonNullable<ReturnType<typeof approval>>) {
    if (action === 'trim') {
      return (await trimDisk(plan.readings[2], () => current(plan)))
        ? 'Ubuntu finished trimming.'
        : 'Could not confirm Ubuntu trimmed the disk.'
    }
    if (action === 'updates') {
      let removed = 0
      for (const file of files) {
        if (!current(plan)) {
          break
        }
        const result = await updates(view.version, file).catch(() => [])
        if (result.length === 1) {
          removed++
        }
      }
      return `Removed ${removed} of ${files.length} old Director files.`
    }
    let closed = 0
    for (const n of view.board.nodes) {
      if (
        current(plan) &&
        plan.eligible.includes(n.session!) &&
        finishedAt.get(n.session!) === n.end &&
        canClose(n)
      ) {
        const result = await host.team.finish(n, 'Completed', true).catch(() => undefined)
        if (result) {
          closed++
        }
      }
    }
    return `Closed ${closed} of ${plan.eligible.length} finished helper sessions.`
  }
  async function apply(plan: Plan, action: NonNullable<ReturnType<typeof approval>>) {
    const outcome = await perform(plan, action).catch(() => 'Could not confirm the action.')
    if (!current(plan)) {
      return
    }
    plan.outcome = outcome
    step(plan, 'Measuring again in 20 seconds')
    await wait(20000)
    if (!current(plan)) {
      return
    }
    const after = await observeComputer(true)
    if (!current(plan)) {
      return
    }
    plan.after = after
    complete(plan, true)
  }
  function approve(c: Command) {
    const plan = view.plan
    if (!plan) {
      return
    }
    const action = approval(plan, c)
    if (!action) {
      return
    }
    plan.ready = false
    plan.outcome = 'Action requested.'
    step(plan, 'Applying your choice')
    void apply(plan, action).catch(() => {
      if (current(plan)) {
        step(plan, 'Could not verify the change. Try again.', true)
      }
    })
  }
  async function settings(c: Command) {
    const plan = view.plan
    const last = plan?.after ?? plan?.readings[2]
    if (process.platform !== 'win32' || !plan || plan.id !== c.id || !last) {
      return
    }
    const options = suggestions(last)
    if (c.text === 'recording' && options.recording) {
      await shell.openExternal('ms-settings:gaming-gamedvr')
    }
    if (c.text === 'startup' && options.startup?.length) {
      await shell.openExternal('ms-settings:startupapps')
    }
  }
  return { stop, optimize, approve, settings }
}
