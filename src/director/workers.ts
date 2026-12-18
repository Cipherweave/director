import { closers } from './worker-close'
import { effortFor } from './shared'
import { randomUUID } from 'node:crypto'
import { checkStart } from './capacity'
import { add, type Chat, type Command, type Program, type View } from './shared'
import type { provider } from './provider'
import { schedule, type flags } from './commands'

export function makeChat(name: string, agent: Program, model: string, parent?: Chat): Chat {
  return {
    id: randomUUID(),
    session: randomUUID(),
    name,
    parent: parent?.id ?? null,
    agent,
    model,
    depth: parent ? parent.depth + 1 : 0,
    state: 'Starting',
    start: Date.now(),
    messages: [],
    line: 'Starting'
  }
}
export function workers(
  view: View,
  update: () => void,
  clients: Map<string, ReturnType<typeof provider>>,
  launch: (node: Chat, text: string) => void,
  say: (node: Chat, text: string, from?: string) => void,
  close: (n: Chat) => void,
  changing: (id: string) => boolean
) {
  const crew = (manager: Chat) =>
    view.board.nodes.filter((n) => n.parent === manager.id && !n.archived)
  const count = (manager: Chat) =>
    crew(manager).reduce(
      (sum, n) => sum + (clients.has(n.id) ? 1 : 0) + (n.tasks ?? 0),
      (manager.wake ? 1 : 0) + (manager.tasks ?? 0)
    )
  function announce(text: string) {
    const director = view.board.nodes[0]
    add(director, text, 'Director app')
    ;(director.notes ??= []).push(text)
  }
  const end = closers(view, clients, update, close, changing)
  let starting = false
  async function start(actor: Chat, request: Command, token?: string) {
    if (starting) {
      throw new Error('Another launch is in progress. Retry shortly.')
    }
    if (!actor || actor.depth >= 2 || actor.closing || actor.archived) {
      throw new Error('Only active Directors and Managers can start workers.')
    }
    const { name, agent, model, effort, text } = request
    if (
      !name?.trim() ||
      /[\r\n\u2028\u2029]/.test(name) ||
      !text?.trim() ||
      !agent ||
      !view.available.includes(agent)
    ) {
      throw new Error('Enter a name, a task and an available program.')
    }
    const manual = request.action === 'manager' && !token
    const keep = request.action === 'manager'
    if (keep && actor.parent) {
      throw new Error('Choose the Director first.')
    }
    if (
      !actor.depth &&
      view.board.nodes.some(
        (n) => !n.archived && n.name.toLowerCase() === name.trim().toLowerCase()
      )
    ) {
      throw new Error('Choose another name or message the existing Manager.')
    }
    starting = true
    try {
      const data = await checkStart(view.settings?.force || (manual && request.force), manual)
      if (
        !view.board.nodes.includes(actor) ||
        actor.closing ||
        actor.archived ||
        changing(actor.id) ||
        (!manual && clients.get(actor.id)?.token !== token)
      ) {
        throw new Error('Session changed.')
      }
      const director = view.board.nodes[0]
      const inherit =
        agent === director.agent ? director : agent === actor.agent ? actor : undefined
      const worker = makeChat(name.trim(), agent, model?.trim() || inherit?.model || '', actor)
      if (!manual && !inherit && !model?.trim()) {
        throw new Error('Specify --model when changing providers.')
      }
      worker.effort = effortFor(worker.model, agent, effort || inherit?.effort || director.effort)
      worker.folder =
        (keep ? view.settings?.manager : view.settings?.helper)?.folder ||
        actor.folder ||
        view.folder
      worker.interactive = view.settings?.realTerminal !== false
      worker.slot = data?.at
      worker.kept = keep
      const from = manual ? 'You' : actor.name
      if (worker.interactive) {
        worker.outgoing = { text, from }
      } else {
        add(worker, text, from)
      }
      if (!data?.memory) {
        add(worker, 'Started without a memory reading.', 'Director app')
      }
      launch(worker, text)
      view.board.nodes.push(worker)
      const area = view.board.areas.find((a) => a.name === worker.name && !a.manager)
      if (area && worker.depth === 1) {
        area.manager = worker.id
      }
      if (keep) {
        if (!area) {
          view.board.areas.push({
            id: randomUUID(),
            manager: worker.id,
            name: worker.name,
            checks: []
          })
        }
        announce(`${worker.name} is always on. ${text}`)
      }
      update()
      return { dispatchId: worker.id, resources: data?.summary ?? 'Memory unavailable' }
    } finally {
      starting = false
    }
  }
  async function remove(manager: Chat) {
    if (!manager.kept || manager.archived || manager.closing) {
      throw new Error('Select an always on Manager.')
    }
    const group = [...crew(manager), manager]
    if (group.some((n) => changing(n.id))) {
      throw new Error('Wait for Reload to finish.')
    }
    const total = count(manager)
    for (const n of group) {
      n.closing = true
    }
    manager.line = `Stopping ${total} background task${total === 1 ? '' : 's'}`
    update()
    const stop = async (n: Chat) => {
      const client = clients.get(n.id)
      if (client && !(await client.finish())) {
        throw new Error(`Could not verify that ${n.name} stopped. Manager kept.`)
      }
      close(n)
      n.tasks = 0
      n.state = 'Stopped'
    }
    try {
      for (const helper of group.slice(0, -1)) {
        await stop(helper)
      }
      manager.wake = undefined
      await stop(manager)
    } catch {
      for (const n of group) {
        n.closing = false
      }
      manager.line = 'Could not confirm that the Manager stopped.'
      add(manager, manager.line, 'Director app')
      update()
      throw new Error(manager.line)
    }
    for (const n of group) {
      n.retired = true
    }
    update()
    await new Promise((resolve) => setTimeout(resolve, 580))
    for (const n of group) {
      n.archived = true
      n.closing = false
      n.retired = false
      n.kept = false
      n.removed = true
    }
    view.board.areas = view.board.areas.filter(
      (area) => area.manager !== manager.id || area.checks.length
    )
    for (const area of view.board.areas) {
      if (area.manager === manager.id) {
        area.manager = undefined
      }
    }
    announce(`${manager.name} removed.`)
    update()
    return { removed: manager.id }
  }
  function route(actor: Chat, op: string, arg: ReturnType<typeof flags>) {
    if (op === 'worker-stop') {
      return end.stop(actor, arg)
    }
    if (op === 'worker-start' || op === 'manager-start') {
      const preset = op === 'manager-start' ? view.settings?.manager : view.settings?.helper
      const agent = arg('agent', false) || preset?.agent || actor.agent
      if (agent !== 'claude' && agent !== 'codex') {
        throw new Error('Choose claude or codex.')
      }
      return start(
        actor,
        {
          action: op === 'manager-start' ? 'manager' : 'worker',
          name: arg('name', false) || arg('task-title'),
          text: arg('spec'),
          agent,
          model: arg('model', false) || (preset?.agent === agent ? preset.model : ''),
          effort: arg('effort', false) || preset?.effort
        },
        clients.get(actor.id)?.token
      )
    }
    if (actor.parent) {
      throw new Error('Only the Director manages the team.')
    }
    const name = arg('name')
    const target = view.board.nodes.find(
      (n) => n.kept && n.name === name && !n.archived && !n.closing
    )
    if (!target) {
      throw new Error('Use manager-start for a new Manager or worker-stop --id for a helper.')
    }
    if (op === 'manager-remove') {
      const message = actor.messages
        .findLast((m) => m.from === 'You')
        ?.text.trim()
        .toLowerCase()
      if (
        !message ||
        !['remove', 'remove manager', 'please remove', 'please remove manager'].some(
          (action) => message.replace(/[.!]$/, '') === `${action} ${name.toLowerCase()}`
        )
      ) {
        throw new Error(`Ask the person to say "Remove ${name}" or use Remove on the map.`)
      }
      return remove(target)
    }
    if (op !== 'manager-message') {
      throw new Error('Unknown operation.')
    }
    const text = arg('spec')
    if (schedule(target, text, arg)) {
      update()
    } else {
      say(target, text, 'Director')
    }
    return { manager: target.id }
  }
  function tick() {
    for (const n of view.board.nodes) {
      if (
        (n.interactive && !n.ready) ||
        n.restored ||
        n.state === 'Paused' ||
        !n.kept ||
        n.closing ||
        !n.wake ||
        n.wake.at > Date.now() ||
        n.state === 'Working' ||
        n.question ||
        changing(n.id)
      ) {
        continue
      }
      const { text, left, interval } = n.wake
      n.wake =
        left && left > 1 && interval
          ? { text, left: left - 1, interval, at: Date.now() + interval }
          : undefined
      try {
        say(n, text, 'Timer')
      } catch {
        n.wake = undefined
        add(n, 'Could not continue this task, try again.', 'Director app')
        update()
      }
    }
  }
  return { start, route, remove, count, tick, finish: end.finish }
}
