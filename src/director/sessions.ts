import { reload } from './handover'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { add, type Chat, type View, type Program } from './shared'
import { provider, type Event } from './provider'
import { setAgentProcessChatReader } from '../main/memory/agent-process-registry'
import { measure } from './usage'
import { alarms, percent } from '../shared/agent-map/resources'
import { flags, checklist } from './commands'
export const root = process.env.ORCA_MAP_ROOT!
const cli = resolve(root, '../bin/director')
type Client = ReturnType<typeof provider>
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
export function sessions(view: View, update: () => void) {
  const clients = new Map<string, Client>()
  const replies = new Map<string, (yes: boolean) => void>()
  const preparing = new Map<string, (e: Event) => void>()
  const swaps = new Map<string, () => void>()
  const signals = new Set<string>()
  const find = (id: string) => view.board.nodes.find((n) => n.id === id)
  setAgentProcessChatReader((id) => {
    const n = find(id)
    return n ? { agent: n.name, name: n.name, worktreeId: view.folder } : null
  })
  function close(n: Chat) {
    swaps.get(n.id)?.()
    clients.get(n.id)?.stop()
    clients.delete(n.id)
    replies.delete(n.id)
    n.pending = undefined
    n.question = false
  }
  function verify() {
    try {
      if (!lstatSync(cli).isFile()) {
        throw new Error('Invalid command path')
      }
      accessSync(cli, constants.X_OK)
    } catch {
      throw new Error('Director command missing. Reinstall Director before starting an agent.')
    }
  }
  async function preflight() {
    verify()
    const r = await runProcess({ program: cli, args: ['ping'], timeoutMs: 5000 })
    if (r.code !== 0 || r.stdout.trim() !== JSON.stringify(view.board.run)) {
      throw new Error('Private Director runtime unavailable. Restart this copy of Director.')
    }
  }
  function receive(n: Chat, e: Event) {
    const draft = preparing.get(n.id)
    if (draft && !e.failure) {
      draft(e)
      return
    }
    if (e.say) {
      add(n, e.say)
      n.line = e.say.split('\n')[0].slice(0, 180)
    }
    if (e.model) {
      n.model = e.model
    }
    if (e.context != null) {
      n.spent = e.context
    }
    if (e.note) {
      n.line = e.note
    }
    if (e.question && e.answer) {
      if (replies.has(n.id)) {
        e.answer(false)
        return
      }
      replies.set(n.id, e.answer)
      n.pending = e.question
      n.question = true
      n.state = 'Waiting for you'
    }
    if (e.done && !n.question) {
      n.state = n.parent ? 'Done' : 'Idle'
      n.end = Date.now()
    }
    if (e.failure) {
      close(n)
      n.state = 'Failed'
      n.line = e.failure
      add(n, e.failure, 'Director app')
    }
    update()
  }
  function launch(n: Chat, text: string) {
    verify()
    if (!view.available.includes(n.agent)) {
      throw new Error('Program unavailable. Start Director from your terminal.')
    }
    const role = n.depth === 0 ? view.roles.director : n.depth === 1 ? view.roles.manager : ''
    const prompt = [role, text].filter(Boolean).join('\n\n')
    const client = provider(view.folder, n, prompt, (e) => receive(n, e))
    clients.set(n.id, client)
    n.line = text.split('\n')[0]
    n.state = 'Working'
    n.end = undefined
  }
  function say(n: Chat, text: string) {
    if (n.pending || n.question || swaps.has(n.id) || n.state === 'Working') {
      throw new Error('Wait for the current turn to finish.')
    }
    const session = clients.get(n.id)
    if (session) {
      session.ask(text)
    } else {
      n.session = randomUUID()
      const prior = n.messages.length ? JSON.stringify(n.messages.slice(-12)) : ''
      launch(n, [prior, text].filter(Boolean).join('\n'))
    }
    n.end = undefined
    n.state = 'Working'
    n.retired = false
    n.archived = false
    add(n, text, 'You')
    update()
  }
  function answer(n: Chat, yes: boolean) {
    const respond = replies.get(n.id)
    if (!respond) {
      return
    }
    replies.delete(n.id)
    n.question = false
    n.pending = undefined
    n.state = 'Working'
    respond(yes)
    update()
  }
  let starting = false
  async function execute(args: string[], token?: string): Promise<unknown> {
    const [group, op, ...rest] = args
    if (group === 'ping') {
      return view.board.run
    }
    if (group !== 'orchestration') {
      throw new Error(
        'Use director orchestration resources, checklist, worker-start or task-update.'
      )
    }
    if (op === 'resources') {
      return measure()
    }
    const pair = [...clients].find(([, client]) => client.token === token)
    const n = pair && find(pair[0])
    const arg = flags(rest)
    const person = !token && arg('force', false) && op === 'worker-start'
    const actor = person ? view.board.nodes[0] : n
    if (!actor || actor.archived || swaps.has(actor.id)) {
      throw new Error('This command requires a live Director session.')
    }
    if (op === 'checklist') {
      const result = checklist(view.board, actor, arg)
      update()
      return result
    }
    if (op === 'task-update') {
      actor.line = arg('note')
      update()
      return { updated: true }
    }
    if (op !== 'worker-start' || actor.depth >= 2) {
      throw new Error('Only the Director and Managers start workers.')
    }
    if (starting) {
      throw new Error('Another launch is in progress. Retry shortly.')
    }
    starting = true
    try {
      const agent = arg('agent')
      if (agent !== 'claude' && agent !== 'codex') {
        throw new Error('Choose claude or codex.')
      }
      const task = arg('spec')
      const data = await measure()
      if (!person && (data.room === 0 || (percent(data.memory) ?? 0) > 92)) {
        throw new Error(`${data.summary}. Only the person can use --force.`)
      }
      if (
        !view.board.nodes.includes(actor) ||
        (!person && clients.get(actor.id)?.token !== token)
      ) {
        throw new Error('Session changed.')
      }
      const worker = makeChat(arg('task-title'), agent, arg('model', false), actor)
      add(worker, task, actor.name)
      launch(worker, task)
      view.board.nodes.push(worker)
      for (const a of view.board.areas) {
        if (!a.manager && a.name === worker.name) {
          a.manager = worker.id
        }
      }
      update()
      return { dispatchId: worker.id, resources: data.summary }
    } finally {
      starting = false
    }
  }
  async function sample() {
    const data = await measure()
    const director = view.board.nodes[0]
    if (!director || director.state !== 'Idle' || swaps.has(director.id)) {
      return data
    }
    const warnings = []
    for (const [id, msg] of alarms(data)) {
      if (!msg) {
        signals.delete(id)
      } else if (!signals.has(id)) {
        warnings.push(msg)
        signals.add(id)
      }
    }
    if (warnings.length && clients.has(director.id)) {
      const text = warnings.join('. ')
      add(director, text, 'Computer')
      clients.get(director.id)?.ask(text)
      director.state = 'Working'
      update()
    }
    return data
  }
  return {
    close,
    launch,
    say,
    answer,
    reload: (n: Chat) =>
      reload(n, { swaps, preparing, verify, replies, clients, view, update, receive, root }),
    execute,
    sample,
    preflight,
    active: (id: string) => clients.has(id),
    changing: (id: string) => swaps.has(id)
  }
}
