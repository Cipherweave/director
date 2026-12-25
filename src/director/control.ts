// What may be done to an agent on the map, whoever asks for it: the Director by command, for
// any agent under it and in any state, a manager for its own helpers, the person in the window.
import { rowMark, sameName } from '../shared/agent-map/layers'
import { readBoardFacts } from './board-index'
import { under } from './item-state'
import { retire } from './native'
import { resume } from './resume'
import { schedule, type flags } from './commands'
import { headOf, type By } from './inbox'
import type { closers } from './worker-close'
import type { provider } from './provider'
import type { Chat, View } from './shared'

export const FORCE = 'It is working now. Add --force yes to do it anyway.'
const verbs = [
  'message',
  'pause',
  'resume',
  'continue',
  'reload',
  'stop',
  'rename',
  'move',
  'remove'
] as const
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

/** So long the answer to a message waits for the disk. */
const SAVE = 5000

export function controls(
  view: View,
  {
    clients,
    update,
    launch,
    say,
    close,
    changing,
    remove,
    finish,
    reload,
    saved
  }: {
    clients: Map<string, ReturnType<typeof provider>>
    update: () => void
    launch: (n: Chat, text: string, returning?: boolean) => void
    say: (n: Chat, text: string, from?: string, files?: [], by?: By) => { queued: boolean }
    close: (n: Chat) => void
    changing: (id: string) => boolean
    remove: (n: Chat, force: boolean) => Promise<unknown>
    finish: ReturnType<typeof closers>['finish']
    reload: (n: Chat) => unknown
    saved: () => Promise<void>
  }
) {
  const here = (n: Chat) => !n.archived && !n.retired
  /** A name nobody else goes by. What the person calls another one counts only for the person. */
  function free(n: Chat, name: string, seen = false) {
    const next = name.trim()
    if (!next || next.length > 80 || /[\p{Cc}\u2028\u2029]|^you$/iu.test(next)) {
      throw new Error('Enter a name.')
    }
    const taken = (x: Chat) => sameName(x.name, next) || (seen && sameName(x.label, next))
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
    return { renamed: next }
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
  function act(
    verb: Verb,
    n: Chat,
    force: boolean,
    arg: ReturnType<typeof flags>,
    actor = view.board.nodes[0]
  ): unknown {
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
        n.wake = n.queued = n.sent = n.unread = undefined
        update()
        return { paused: n.name, stopped: n.name }
      case 'resume':
      case 'continue':
        return { agent: n.name, resumed: resume(n, { launch, say }) }
      case 'reload':
        if (n.state === 'Paused' && !n.held) {
          resume(n, { launch, say })
        }
        return reload(n)
      case 'message': {
        const text = arg('spec')
        if (n.state === 'Paused' && n.held) {
          throw new Error('It is paused. Use manager-resume first.')
        }
        if (schedule(n, text, arg)) {
          update()
          return { agent: n.name, timer: true }
        }
        const from = actor.parent ? actor.name : 'Director'
        const { queued } = say(n, text, from, [], { head: headOf(actor, n), sender: actor.id })
        const done = { agent: n.name, ...(queued ? { queued: true } : { sent: true }) }
        // Only said once an app that is killed would know of it.
        const late = new Promise<boolean>((end) => setTimeout(() => end(false), SAVE))
        return Promise.race([saved().then(() => true), late]).then((ok) =>
          ok ? done : { ...done, note: 'It is on its way. The app could not save it yet.' }
        )
      }
    }
  }
  function route(actor: Chat, op: string, arg: ReturnType<typeof flags>) {
    const verb = verbOf(op)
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
    if (changing(n.id) && !force && verb !== 'rename' && verb !== 'message') {
      throw new Error('Wait for Reload to finish, or add --force yes.')
    }
    return act(verb, n, force, arg, actor)
  }
  /** The person's own window: the same pause, resume and stop the Director has by command. */
  function person(n: Chat, verb: 'pause' | 'resume' | 'stop') {
    return act(verb, n, true, (() => '') as unknown as ReturnType<typeof flags>)
  }
  return { route, rename, label, pause, end, clients, person }
}
