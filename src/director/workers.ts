import { job } from './job-marks'
import { programOf } from './program-options'
import { attachManager, shortModel } from '../shared/agent-map/layers'
import { closers } from './worker-close'
import { controls, managerNamed } from './control'
import { effortFor, namedModel, startModel } from './model-choices'
import { randomUUID } from 'node:crypto'
import { ASK, HAND_IN, settleTasks } from './task'
import type { By } from './inbox'
import { firstTasks } from './first-task'
import { inTerminal, presetFolder } from './preferences'
import type { notices } from './notices'
import { enter, leave, open, startQueue, type Entered } from './starts'
import { add, tell, type Chat, type Command, type Program, type Stored, type View } from './shared'
import { itemFor, rowLine } from './item-given'
import { timers } from './timers'
import { audit } from './signals'
import { wakeIdle } from './wake-idle'
import { showSteps } from './heavy-owner'
import { tellEnds } from './heavy-ended'
import { remover } from './worker-remove'
import { keeper, shownIn } from './receipts'
import { codexWaker } from './codex-waker'
import { transcriptPath } from './program-events'
import { quoted } from './quoted'
import { plainWords } from './queue'
import type { provider } from './provider'
import type { flags } from './commands'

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
  launch: (
    node: Chat,
    text: string,
    returning?: boolean,
    files?: Stored[],
    force?: boolean
  ) => void,
  say: (node: Chat, text: string, from?: string, files?: [], by?: By) => { queued: boolean },
  close: (n: Chat) => void,
  changing: (id: string) => boolean,
  reload: (n: Chat) => unknown,
  report: ReturnType<typeof notices>,
  /** Resolves once the state of now is in the file. */
  saved: () => Promise<void> = () => Promise.resolve()
) {
  const crew = (manager: Chat) =>
    view.board.nodes.filter((n) => n.parent === manager.id && !n.archived)
  const count = (manager: Chat, under = crew(manager)) =>
    under.reduce(
      (sum, n) => sum + (clients.has(n.id) ? 1 : 0) + (n.tasks ?? 0),
      (manager.wake ? 1 : 0) + (manager.tasks ?? 0)
    )
  /** The person reads the short line; what an agent was told stands only in the Director's notes. */
  function announce(text: string, task = '') {
    const director = view.board.nodes[0]
    tell(director, text)
    ;(director.notes ??= []).push(`${text} ${task}`.trim())
  }
  const end = closers(view, clients, update, close, changing, report.tell)
  open.add(view)
  function run(n: Chat, { data }: Entered, said: { text: string; from: string }) {
    const spec = n.task?.wish?.spec ?? n.first?.text ?? said.text
    n.slot = data?.slot
    n.startSide = data?.side
    n.start = Date.now()
    if (n.task) {
      n.task.at = n.start
    }
    if (n.interactive) {
      n.outgoing = { ...said, words: spec, at: n.start }
    } else {
      add(n, said.text, said.from)
    }
    if (!data?.memory) {
      add(n, 'Started without a memory reading.', 'Director app')
    }
    n.first = n.interactive ? { text: spec, at: Date.now() } : undefined
    launch(n, spec)
  }
  const queue = startQueue(
    view,
    {
      start: (n, got) => run(n, got, n.task!.wish!),
      failed: (n, why) => {
        Object.assign(n, { state: 'Failed', line: why })
        report.tell(n, `could not start. ${quoted(why)}`)
        update()
      }
    },
    update
  )
  async function start(actor: Chat, request: Command, token?: string, boss = actor) {
    if (!actor || actor.depth >= 2 || actor.closing || actor.archived) {
      throw new Error('Only active Directors and Managers can start workers.')
    }
    const { name, agent, model, effort, text } = request
    if (
      !name?.trim() ||
      /[\r\n\u2028\u2029]/.test(name) ||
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
      if (
        !actor.depth &&
        view.board.nodes.some(
          (n) => !n.archived && n.name.toLowerCase() === name.trim().toLowerCase()
        )
      ) {
        throw new Error('Choose another name or message the existing Manager.')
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
    const { moved, ...chosen } = startModel(request, manual, inherit)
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
    const from = manual ? 'You' : actor.name
    const words = manual ? text : plainWords(text, from)
    if (keep) {
      Object.assign(worker, { brief: text, first: { text: words, at: Date.now() } })
    } else {
      // Its commits stay in the project when a worktree goes; a file the task named would not.
      const own =
        'You can take your own git worktree if you need one; use the same one for every step. Commit your work there on a branch and remove that worktree, both before you hand in. Leave everything the task names or asks for, however large. Of large temporary folders only those that were your own idea go too.'
      const spec = `${words}\n\n${own}\n\nWhen it is finished: ${HAND_IN}`
      worker.task = { state: 'open', at: worker.start, wish: { spec, text, from } }
    }
    const force = manual && (request.force || view.settings?.force)
    const got = await enter(view, worker, { manual, force })
    try {
      here()
    } catch (e) {
      leave(worker, got)
      throw e
    }
    if (got) {
      run(worker, got, { text, from })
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
      ...moved,
      ...(worker.effort && { effort: worker.effort }),
      ...(!got && { waiting: worker.line }),
      ...(got && { resources: got.data?.summary ?? 'Memory unavailable' })
    }
  }
  const remove = remover(view, clients, { update, close, changing, announce, crew, count })
  const team = controls(view, {
    clients,
    update,
    launch,
    say,
    close,
    changing,
    remove,
    finish: end.finish,
    reload,
    saved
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
  const chatOf = async (n: Chat) =>
    n.transcript &&
    transcriptPath(n, n.folder || view.folder, {
      session_id: n.transcript.session,
      transcript_path: n.transcript.path
    })
  const receipts = keeper(() => view.board, chatOf, update)
  const codex = codexWaker(view, (id) => clients.has(id) && !changing(id), update)
  let looked = Date.now()
  /** After sleep or a long stop no host has spoken yet: that is not the end of the steps. */
  const slept = (now: number) => {
    const gap = now - looked
    looked = now
    return gap > 10000
  }
  const shown = async (n: Chat, line: string, at: number) => {
    const path = await chatOf(n)
    const seen = path && (await shownIn(path, [{ lines: [line], at, sent: at, tries: 1 }]))
    return seen ? !!seen.gone.length : undefined
  }
  function tick() {
    job('tick', look)
  }
  function look() {
    if (!slept(Date.now()) && showSteps(view.board.nodes, Date.now())) {
      update()
    }
    const open = (id: string) => clients.has(id) && !changing(id)
    if (tellEnds(view.board.nodes, { open, say, log: audit, saved, shown }, Date.now())) {
      update()
    }
    report.tick(Date.now())
    void receipts(Date.now())
    void codex(Date.now())
    void queue(Date.now())
    firstTasks(view.board.nodes, Date.now(), {
      tell: report.tell,
      again: (n, text) => {
        const { outgoing, queued } = n
        close(n)
        // It goes in with the start again, so it does not wait as well.
        Object.assign(n, { queued, outgoing: outgoing && { ...outgoing, failed: undefined } })
        tell(n, 'Its program did not take the task. Started once more.')
        launch(n, text)
        update()
      }
    })
    settleTasks(view, Date.now(), {
      close: (n) => {
        const plan = view.plan
        if (
          plan &&
          !plan.done &&
          ((!plan.ready && !plan.outcome) || plan.eligible.includes(n.session!))
        ) {
          return
        }
        void end.finish(n, 'Completed', true).catch(() => update())
      },
      ask: (n) => report.ask(n, ASK)
    })
    timers(view, changing, say, update)
    wakeIdle(view, changing, say, update, Date.now())
  }
  return {
    start,
    route,
    count,
    tick,
    tell: report.tell,
    handed: end.handed,
    finish: end.finish,
    control: team
  }
}
