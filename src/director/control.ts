// What may be done to an agent on the map, whoever asks for it: the Director by command, for
// any agent under it and in any state, a manager for its own helpers, the person in the window.
import { rowMark, sameName } from '../shared/agent-map/layers'
import { answersTo } from '../shared/agent-map/names'
import { readBoardFacts } from './board-index'
import { under } from './item-state'
import { retire } from './native'
import { canContinue, resume } from './resume'
import { effortFor, modelError, namedEffort } from './model-choices'
import { programOf } from './program-options'
import type { flags } from './commands'
import type { closers } from './worker-close'
import type { provider } from './provider'
import type { Chat, View } from './shared'

export const FORCE = 'It is working now. Add --force yes to do it anyway.'
/** The app shows the team and carries no messages: the programs' own tools do that. */
export const NO_POST =
  'Director delivers nothing. Claude has SendMessage and ListAgents. For a Codex helper, use codex queue.'
const verbs = ['pause', 'resume', 'continue', 'reload', 'stop', 'rename', 'move', 'remove'] as const
type Verb = (typeof verbs)[number]
export const verbOf = (op: string) =>
  verbs.find((v) => /^(manager|worker|agent)-/.test(op) && op.replace(/^\w+-/, '') === v)

/** The manager a helper is to work under. The second level of the map holds only managers. */
export function managerNamed(view: View, name: string) {
  const found = view.board.nodes.find(
    (n) => n.kept && !n.archived && !n.retired && !n.closing && sameName(n.name, name)
  )
  if (!found) {
    const names = view.board.nodes.filter((n) => n.kept && !n.archived && !n.retired)
    throw new Error(
      `No manager has that name. Managers: ${names.map((n) => n.name).join(', ') || 'none yet'}.`
    )
  }
  return found
}

export function controls(
  view: View,
  {
    clients,
    update,
    launch,
    close,
    changing,
    remove,
    finish,
    reload
  }: {
    clients: Map<string, ReturnType<typeof provider>>
    update: () => void
    launch: (n: Chat, text: string, returning?: boolean) => void
    close: (n: Chat) => void
    changing: (id: string) => boolean
    remove: (n: Chat, force: boolean) => Promise<unknown>
    finish: ReturnType<typeof closers>['finish']
    reload: (n: Chat, force?: boolean) => unknown
  }
) {
  const here = (n: Chat) => !n.archived && !n.retired
  /** A name nobody else goes by. What the person calls another one counts only for the person. */
  function free(n: Chat, name: string, seen = false) {
    const next = name.trim()
    if (!next || next.length > 80 || /[\p{Cc}\u2028\u2029]|^you$/iu.test(next)) {
      throw new Error('Enter a name.')
    }
    const taken = (x: Chat) => answersTo(x, next) || (seen && sameName(x.label, next))
    if (view.board.nodes.some((x) => x !== n && here(x) && taken(x))) {
      throw new Error('Another agent has that name.')
    }
    return next
  }
  /** What the person calls it on the map. Agents keep its name and id. Empty: its own name again. */
  function label(n: Chat, text: string) {
    if (!text.trim() || sameName(text, n.name)) {
      delete n.label
    } else {
      n.label = free(n, text, true)
    }
    update()
  }
  function rename(n: Chat, name = '') {
    const next = free(n, name)
    const old = n.name
    n.name = next
    // Its own lines in the chat are found by its name, and its section is called like it.
    for (const m of n.messages) {
      if (m.from === old) {
        m.from = next
      }
    }
    for (const a of view.board.areas) {
      if (a.manager === n.id && sameName(a.name, old)) {
        a.name = next
      }
    }
    update()
    // The program keeps the name it was started with (--name, program-options.ts).
    return {
      renamed: next,
      ...(n.address &&
        !sameName(n.address, next) && {
          note: `SendMessage reaches it as "${n.address}" until it is opened again.`
        })
    }
  }
  /** Closes its program and keeps its place. Continued later, it goes on where it was. */
  function pause(n: Chat, cut: boolean) {
    close(n)
    n.state = n.interactive || n.deferred ? 'Paused' : 'Stopped'
    n.line = ''
    n.held = true
    n.cut = cut || undefined
    update()
    return { paused: n.name }
  }
  /** Its program never took the first task: a new program starts with that same task. */
  function again(n: Chat) {
    if (!n.first?.told) {
      return false
    }
    const { text } = n.first
    close(n)
    n.first = { text, at: Date.now() }
    n.state = 'Starting'
    n.line = ''
    n.held = n.cut = undefined
    launch(n, text)
    update()
    return true
  }
  async function end(n: Chat, force: boolean) {
    if (n.kept) {
      return remove(n, force)
    }
    if (n.observed || n.helper) {
      // It lives inside the program that started it: only its row can be taken away.
      retire(view, n, update)
      update()
      return { removed: n.name }
    }
    await finish(n, 'Removed', false, force)
    return { removed: n.name }
  }
  /** Under another manager, with its own helpers. Its program and its chat are not touched. */
  function move(n: Chat, to: Chat) {
    if (n.kept) {
      throw new Error('A manager stays under the Director. Only helpers move.')
    }
    const by = to.depth + 1 - n.depth
    // One reading for all of them, over before anything is changed.
    const along = readBoardFacts(view.board, () =>
      view.board.nodes.filter((x) => under(view.board, x, n.id))
    )
    for (const x of along) {
      x.depth += by
    }
    n.parent = to.id
    for (const a of view.board.areas) {
      if (a.manager === n.id) {
        a.manager = to.id
      }
    }
    update()
    return { moved: n.name, under: to.name }
  }
  /** Another model or level for its next session, as a command names it. */
  function choice(n: Chat, arg: ReturnType<typeof flags>) {
    const model = arg('model', false)
    const level = arg('effort', false)
    if (!model && !level) {
      if (arg('exact', false)) {
        throw new Error('--exact goes with --model.')
      }
      return
    }
    const wrong =
      model && (programOf(model) ?? n.agent) !== n.agent
        ? `It runs in ${n.agent}. For a model of another program start a new agent.`
        : modelError(n.agent, model, [])
    if (wrong) {
      throw new Error(wrong)
    }
    const effort = namedEffort(model || n.reported?.model || n.model, n.agent, level)
    return {
      ...(model && {
        model,
        exact: arg('exact', false) === 'yes' || undefined,
        // A level the new model does not have would keep it from opening.
        effort: effortFor(model, n.agent, n.effort)
      }),
      ...(effort && { effort })
    }
  }
  function act(verb: Verb, n: Chat, force: boolean, arg: ReturnType<typeof flags>): unknown {
    const busy = rowMark(n) === 'working'
    if (['remove', 'stop'].includes(verb) && busy && !force) {
      throw new Error(FORCE)
    }
    if (verb === 'rename') {
      return rename(n, arg('to'))
    }
    if (verb === 'remove' || (verb === 'stop' && !n.kept)) {
      return end(n, force)
    }
    if (n.observed || n.helper) {
      throw new Error('It is part of another agent’s own program: talk to that agent instead.')
    }
    if (verb === 'move') {
      return move(n, managerNamed(view, arg('under')))
    }
    switch (verb) {
      case 'pause':
        return pause(n, n.state === 'Working')
      case 'stop':
        pause(n, false)
        n.queued = n.unread = undefined
        update()
        return { paused: n.name, stopped: n.name }
      case 'resume':
      case 'continue': {
        const next = choice(n, arg)
        if (next) {
          if (!canContinue(n) && !n.first?.told) {
            throw new Error(
              `It is open. Use manager-reload --name "${n.name}" to change its model or level.`
            )
          }
          Object.assign(n, next)
          // The model it last ran with would win over the new one (session-launch.ts).
          n.reported = next.model ? undefined : n.reported
        }
        return { agent: n.name, resumed: again(n) || resume(n, { launch }) }
      }
      case 'reload': {
        const next = choice(n, arg)
        if (next && n.reloading) {
          throw new Error('It is reloading now. Give the new model or level when that is over.')
        }
        if (next) {
          n.choice = next
        }
        if (n.state === 'Paused' && !n.held) {
          resume(n, { launch })
        }
        try {
          const done = reload(n, force)
          return next && done && typeof done === 'object' ? { ...done, with: next } : done
        } catch (error) {
          n.choice = undefined
          throw error
        }
      }
    }
  }
  function route(actor: Chat, op: string, arg: ReturnType<typeof flags>) {
    const verb = verbOf(op)
    if (/^(?:manager|worker|agent)-message$/.test(op)) {
      throw new Error(NO_POST)
    }
    if (!verb) {
      throw new Error('Unknown operation.')
    }
    if (actor.depth >= 2) {
      throw new Error('Only the Director and managers can do this.')
    }
    if (verb === 'move' && actor.parent) {
      throw new Error('Only the Director manages the team.')
    }
    const id = arg('id', false)
    const name = id || arg('name')
    const rows = view.board.nodes.filter(
      (n) => here(n) && (id ? n.id === id : sameName(n.name, name))
    )
    if (rows.includes(actor)) {
      throw new Error('An agent cannot do this to itself.')
    }
    const mine = readBoardFacts(view.board, () =>
      rows.filter((n) => under(view.board, n, actor.id))
    )
    if (mine.length !== 1) {
      throw new Error(
        mine.length
          ? `${mine.length} agents have that name. Use --id.`
          : rows.length
            ? 'That agent is not under you.'
            : 'No agent has that name. The Director starts one with manager-start.'
      )
    }
    const force = arg('force', false) === 'yes'
    const [n] = mine
    if (n.closing && !force) {
      throw new Error('It is closing. Add --force yes to finish it now.')
    }
    if (changing(n.id) && !force && verb !== 'rename') {
      throw new Error('Wait for Reload to finish, or add --force yes.')
    }
    return act(verb, n, force, arg)
  }
  /** The person's own window: the same pause, resume and stop the Director has by command. */
  function person(n: Chat, verb: 'pause' | 'resume' | 'stop') {
    return act(verb, n, true, (() => '') as unknown as ReturnType<typeof flags>)
  }
  return { route, rename, label, pause, end, clients, person }
}
