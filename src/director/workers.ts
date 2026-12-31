import { startChecklistInbox } from './checklist-messages'
import { critical } from './signals'
import { job } from './job-marks'
import { programOf } from './program-options'
import { attachManager, shortModel } from '../shared/agent-map/layers'
import { answersTo } from '../shared/agent-map/names'
import { closers } from './worker-close'
import { controls, managerNamed } from './control'
import { effortFor, namedModel, startModel } from './model-choices'
import { randomUUID } from 'node:crypto'
import { closeFinished } from './task'
import { roleFor } from '../shared/agent-map/roles'
import { CODEX_HAND_IN, HAND_IN } from '../shared/agent-map/checklist-words'
import { roleText } from './runtime'
import { inTerminal, presetFolder } from './preferences'
import { questionsAsked } from './notices'
import { enter, open } from './starts'
import { releaseSlot } from './capacity'
import { add, tell, type Chat, type Command, type Program, type Stored, type View } from './shared'
import { itemFor, rowLine } from './item-given'
import { showSteps } from './heavy-owner'
import { remover } from './worker-remove'
import { plainWords } from './queue'
import type { provider } from './provider'
import type { flags } from './commands'

/** A program that has not taken its first task by then shows so. */
const SLOW = 180000
/** A start answers at once; whether the program took its task is known only later. */
const UNPROVEN = (name: string) =>
  `Not taken yet. team --name "${name}" shows it working once it has its task, and "task not confirmed" if the start failed: then worker-resume gives it the task again.`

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
/** Codex has no way of its own to write to the agent who started it. */
const SILENT_CODEX =
  'Codex cannot write to you. Its answer reaches you through a file that your task names (see help).'

export function workers(
  view: View,
  update: () => void,
  clients: Map<string, ReturnType<typeof provider>>,
  launch: (
    node: Chat,
    text: string,
    returning?: boolean,
    files?: Stored[],
    force?: boolean
  ) => void,
  close: (n: Chat) => void,
  changing: (id: string) => boolean,
  reload: (n: Chat, force?: boolean) => unknown
) {
  const crew = (manager: Chat) =>
    view.board.nodes.filter((n) => n.parent === manager.id && !n.archived)
  const count = (manager: Chat, under = crew(manager)) =>
    under.reduce((sum, n) => sum + (clients.has(n.id) ? 1 : 0) + (n.tasks ?? 0), manager.tasks ?? 0)
  /** The person reads the short line; what an agent was told stands only in the Director's notes. */
  function announce(text: string, task = '') {
    const director = view.board.nodes[0]
    tell(director, text)
    ;(director.notes ??= []).push(`${text} ${task}`.trim())
  }
  const end = closers(view, clients, update, close, changing)
  open.add(view)
  function run(
    n: Chat,
    data: Awaited<ReturnType<typeof enter>>,
    said: { text: string; from: string }
  ) {
    const task = n.task?.wish?.spec ?? n.first?.text ?? said.text
    // Its first words are its guide and its task, as a person would type them. Nothing follows later.
    const role = n.interactive ? roleText(roleFor(view.roles, n), n.folder || view.folder) : ''
    const spec = [role, task].filter(Boolean).join('\n\n')
    n.slot = data.slot
    n.startSide = data.side
    n.start = Date.now()
    if (n.task) {
      n.task.at = n.start
    }
    if (n.interactive) {
      n.outgoing = { ...said, words: spec, at: n.start }
    } else {
      add(n, said.text, said.from)
    }
    if (!data.memory) {
      add(n, 'Started without a memory reading.', 'Director app')
    }
    n.first = n.interactive ? { text: spec, at: Date.now() } : undefined
    launch(n, spec)
  }
  async function start(actor: Chat, request: Command, token?: string, boss = actor) {
    if (!actor || actor.depth >= 2 || actor.closing || actor.archived) {
      throw new Error('Only active Directors and Managers can start workers.')
    }
    const { name, agent, model, effort, text } = request
    if (
      !name?.trim() ||
      /[\p{Cc}\u2028\u2029]/u.test(name) ||
      // Words from "You" are the person's own.
      /^you$/i.test(name.trim()) ||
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
    const here = () => {
      // Asked again after the wait below: two starts may run at once.
      // The name is its address for the others (program-options.ts): nobody shares one.
      if (
        view.board.nodes.some((n) => !n.archived && !n.observed && !n.helper && answersTo(n, name))
      ) {
        throw new Error('Another agent has that name. Choose another one, or write to that agent.')
      }
      if (
        !view.board.nodes.includes(actor) ||
        !view.board.nodes.includes(boss) ||
        boss.closing ||
        boss.archived ||
        boss.retired ||
        actor.closing ||
        actor.archived ||
        actor.retired ||
        changing(actor.id) ||
        (!manual && clients.get(actor.id)?.token !== token)
      ) {
        throw new Error('Session changed.')
      }
    }
    here()
    const give = keep ? undefined : itemFor(view.board, boss, request)
    const director = view.board.nodes[0]
    const inherit = agent === director.agent ? director : agent === actor.agent ? actor : undefined
    // Settings says "Parent model" where none is chosen.
    const chosen = startModel({ ...request, model: request.model || undefined }, inherit)
    const worker = Object.assign(makeChat(name.trim(), agent, chosen.model, boss), chosen)
    if (!manual && !inherit && !model?.trim() && !request.chosen) {
      throw new Error('Specify --model when changing providers.')
    }
    worker.effort = effortFor(worker.model, agent, effort || inherit?.effort || director.effort)
    worker.folder =
      presetFolder(keep ? view.settings?.manager : view.settings?.helper, view.windows, view.wsl) ||
      actor.folder ||
      view.folder
    worker.interactive = inTerminal(view.settings)
    worker.kept = keep
    startChecklistInbox(worker)
    const from = manual ? 'You' : actor.name
    const words = manual ? text : plainWords(text, from)
    if (keep) {
      Object.assign(worker, { brief: text, first: { text: words, at: Date.now() } })
    } else {
      const spec = `${words}\n\nWhen it is finished: ${agent === 'codex' ? CODEX_HAND_IN : HAND_IN}`
      worker.task = { state: 'open', at: worker.start, wish: { spec, text, from } }
    }
    const force = manual && (request.force || view.settings?.force)
    const data = await enter(view, worker, manual, force)
    try {
      here()
      run(worker, data, { text, from })
    } catch (e) {
      releaseSlot(data.slot)
      throw e
    }
    view.board.nodes.push(worker)
    give?.(worker)
    // A manager named like a checklist section is that section's manager, never a second one.
    const area =
      worker.depth === 1 ? attachManager(view.board.areas, view.board.nodes, worker) : undefined
    if (keep) {
      if (!area) {
        view.board.areas.push({
          id: randomUUID(),
          manager: worker.id,
          name: worker.name,
          checks: []
        })
      }
      announce(`${worker.name} is always on.`, text)
    }
    update()
    const row = rowLine(view.board, worker)
    return {
      dispatchId: worker.id,
      name: worker.name,
      ...(row && { row }),
      model: shortModel(worker.model) || `${agent}’s own default`,
      ...(!manual && agent === 'codex' && { note: SILENT_CODEX }),
      ...(worker.effort && { effort: worker.effort }),
      ...(worker.interactive && { task: UNPROVEN(worker.name) }),
      resources: data.memory ? data.summary : 'Memory unavailable'
    }
  }
  const remove = remover(view, clients, { update, close, changing, announce, crew, count })
  const team = controls(view, {
    clients,
    update,
    launch,
    close,
    changing,
    remove,
    finish: end.finish,
    reload
  })
  function route(actor: Chat, op: string, arg: ReturnType<typeof flags>) {
    if (op === 'worker-start' || op === 'manager-start') {
      if (arg('under', false) && (actor.parent || op === 'manager-start')) {
        throw new Error(
          'Leave --under out: a helper you start works under you, and a manager under the Director.'
        )
      }
      const preset = op === 'manager-start' ? view.settings?.manager : view.settings?.helper
      const named = arg('agent', false) || programOf(arg('model', false) ?? '')
      const agent = named || preset?.agent || actor.agent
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
          ...namedModel(arg, agent, preset),
          effort: arg('effort', false) || preset?.effort,
          items: arg.all('item'),
          add: arg('add', false),
          // The person chose this program in Settings: with no model there, its own default.
          chosen: !named && !!preset?.agent && preset.agent === agent
        },
        clients.get(actor.id)?.token,
        arg('under', false) ? managerNamed(view, arg('under')) : actor
      )
    }
    return team.route(actor, op, arg)
  }
  let looked = Date.now()
  /** After sleep or a long stop no host has spoken yet: that is not the end of the steps. */
  const slept = (now: number) => {
    const gap = now - looked
    looked = now
    return gap > 10000
  }
  function tick() {
    job('tick', look)
  }
  function look() {
    if (!slept(Date.now()) && showSteps(view.board.nodes, Date.now())) {
      update()
    }
    questionsAsked(view, Date.now())
    for (const n of view.board.nodes) {
      // Shown on the map, and left to whoever started it.
      if (
        n.first &&
        !n.first.told &&
        !n.deferred &&
        !n.question &&
        Date.now() - n.first.at > SLOW
      ) {
        if (!n.held && !n.closing && !n.archived && !n.removed && !n.retired) {
          critical('task unconfirmed', 'workers')
        }
        n.first.told = true
        n.state = 'Failed'
        n.line = 'Did not take its task'
        update()
      }
    }
    closeFinished(view, Date.now(), (n) => {
      void end.finish(n, 'Completed', true).catch(() => update())
    })
  }
  return {
    start,
    route,
    count,
    tick,
    handed: end.handed,
    finish: end.finish,
    control: team
  }
}
