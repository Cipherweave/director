import { quotaReader } from './limits'
import { reload } from './handover'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { add, type Chat, type View } from './shared'
import { provider, type Event } from './provider'
import { setAgentProcessChatReader } from '../main/memory/agent-process-registry'
import { measure } from './usage'
import { workers } from './workers'
import { step } from './activity'
import { alarms } from '../shared/agent-map/resources'
import { flags, checklist } from './commands'
export const root = process.env.ORCA_MAP_ROOT!
const cli = resolve(root, '../bin/director')
type Client = ReturnType<typeof provider>
export { makeChat } from './workers'
export function sessions(view: View, update: () => void) {
  const clients = new Map<string, Client>()
  const replies = new Map<string, (yes: boolean) => void>()
  const preparing = new Map<string, (e: Event) => void>()
  const swaps = new Map<string, () => void>()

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
  const probes = new Set<string>()
  async function preflight() {
    verify()
    const key = randomUUID()
    probes.add(key)
    const r = await runProcess({
      program: cli,
      args: ['ping'],
      env: { ...process.env, DIRECTOR_CALLER: key },
      timeoutMs: 5000
    }).finally(() => probes.delete(key))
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
      n.line = step(e.say)
    }
    if (e.model && !e.model.startsWith('<')) {
      n.model = e.model
    }
    if (e.context != null) {
      n.context = e.context
    }
    if (e.effort) {
      n.effort = e.effort
    }
    if (e.tasks != null) {
      n.tasks = e.tasks
    }
    if (e.note) {
      if (e.command) {
        n.messages.push({ from: n.name, text: e.note, command: e.command })
      }
      n.line = step(e.note)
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
      n.completedTurn = true
      n.state = n.parent && !n.kept ? 'Done' : 'Idle'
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
    n.line = step(text)
    n.state = 'Working'
    n.end = undefined
  }
  function say(n: Chat, text: string, from = 'You') {
    if (n.closing || n.removed || n.helper) {
      throw new Error('This chat is read only.')
    }
    if (n.pending || n.question || swaps.has(n.id) || n.state === 'Working') {
      throw new Error('Wait for the current turn to finish.')
    }
    const notes = [...(n.notes ?? []), ...Object.values(n.computer ?? {})]
    const prompt = notes.length
      ? `Context from Director, for information only. Do not take action on resource notices.\n${notes.join('\n')}\n\n${text}`
      : text
    const session = clients.get(n.id)
    if (session) {
      session.ask(prompt)
    } else {
      n.session = randomUUID()
      const prior = n.messages.length
        ? JSON.stringify(
            (n.kept && n.messages.length > 12
              ? [n.messages[0], ...n.messages.slice(-12)]
              : n.messages.slice(-12)
            ).map(({ text, from }) => ({ text, from }))
          )
        : ''
      launch(n, [prior, prompt].filter(Boolean).join('\n'))
    }
    n.end = undefined
    n.state = 'Working'
    n.retired = false
    n.archived = false
    n.notes = undefined
    n.computer = undefined
    n.line = step(text)
    add(n, text, from)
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
  const team = workers(view, update, clients, launch, say, close, (id) => swaps.has(id))
  async function execute(args: string[], token?: string): Promise<unknown> {
    const [group, op, ...rest] = args
    if (group === 'ping' && token && probes.delete(token)) {
      return view.board.run
    }
    const pair = token && [...clients].find(([, client]) => client.token === token)
    const actor = pair && find(pair[0])
    if (!actor || actor.archived || actor.closing || swaps.has(actor.id)) {
      throw new Error('This command requires a live Director session.')
    }
    if (group === 'ping') {
      return view.board.run
    }
    if (group !== 'orchestration') {
      throw new Error('Use director orchestration.')
    }
    if (rest.includes('--force')) {
      throw new Error('Only the app window can override capacity.')
    }
    if (op === 'resources') {
      return measure()
    }
    const arg = flags(rest)
    if (op === 'checklist') {
      const result = checklist(view.board, actor, arg)
      update()
      return result
    }
    if (op === 'task-update') {
      actor.line = step(arg('note'))
      update()
      return { updated: true }
    }
    return team.route(actor, op, arg)
  }
  async function sample() {
    const data = await measure()
    const director = view.board.nodes[0]
    if (director) {
      const now = Date.now()
      const active = alarms(data)
      const notices: string[] = []
      for (const [id, msg] of active) {
        if (!msg || now - (director.alerts?.[id] ?? 0) < 3600000) {
          continue
        }
        ;(director.alerts ??= {})[id] = now
        notices.push(msg)
      }
      if (notices.length) {
        director.computer = {
          ...director.computer,
          ...Object.fromEntries([...active].filter(([, msg]) => notices.includes(msg)))
        }
        update()
      }
    }
    return data
  }
  return {
    team,
    close,
    readLimits: quotaReader(view, clients),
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
