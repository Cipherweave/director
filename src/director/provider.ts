import { readKeeperTell } from '../shared/agent-map/keeper'
import { sessionArgs, sessionHooks } from './session-hooks'
import { lifetime } from './program-lifetime'
import { claudeContext } from './claude-context'
import { servers } from './connectors-data'
import { program } from './program'
import { relayedHook } from './hook-relay'
import { limitsReader } from './limits-read'
import { claudeFrame } from './claude'
import type { Frame, Event } from './frame'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { launchProgram, providerPath, stopProgram } from './runtime'
import { jobRows, reportJob } from '../main/memory/map-computer'
import { chatProcess } from '../main/memory/agent-process-registry'
import { codexActivity } from './activity'
import { observe } from './usage'
import { content } from './upload'
import { sendQueue } from './send-queue'
import { codexApproval, codexThreadPermissions } from './codex-review'
import { claudeMcpConfig, codexMcpConfig } from './director-mcp'
import type { Stored, Chat, View } from './shared'
export type { Event } from './frame'
export function provider(
  folder: string,
  node: Chat,
  prompt: string,
  receive: (e: Event) => void,
  resume?: string,
  initial: Stored[] = [],
  settings?: () => View['settings'],
  autoReview?: boolean,
  continueTurn = false,
  startAnyway = false
) {
  if (node.interactive) {
    return program(
      folder,
      node,
      prompt,
      receive,
      resume,
      settings,
      autoReview,
      continueTurn,
      startAnyway
    )
  }
  const permissions = codexThreadPermissions(autoReview)
  let seeking = !!resume
  const token = randomUUID()
  const claude = node.agent === 'claude'
  const args = [
    ...sessionArgs(node, folder, resume, !!settings),
    ...(claude ? claudeMcpConfig(folder) : codexMcpConfig(folder))
  ]
  const child = launchProgram(
    folder,
    node.agent,
    args,
    'session',
    token,
    false,
    continueTurn,
    startAnyway ? '--start-anyway' : node.manualStart ? '--manual' : undefined
  )
  let thread = ''
  let closed = false
  const off =
    settings && sessionHooks(token, node, folder, settings, () => thread || resume, receive)
  const status = child.stderr
  if (status && 'read' in status) {
    createInterface({ input: status }).on('line', (line) => {
      if (closed || relayedHook(line, token, child.stdin, closed)) {
        return
      }
      const keeper = readKeeperTell(line)
      if (keeper) {
        receive({ keeper })
        return
      }
      const tasks = child.pid && reportJob(child.pid, line)
      if (tasks != null && tasks !== (node.tasks ?? 0)) {
        receive({ tasks })
      }
    })
  }
  const life = lifetime(child, stop, 3800)
  const tracking = chatProcess(child, node.id)
  const unlink = tracking.unlink
  function stop() {
    if (closed) {
      return
    }
    closed = true
    off?.()
    unlink()
    if (child.pid) {
      jobRows.delete(child.pid)
    }
    stopProgram(child)
  }
  const send = (v: unknown) => {
    if (!closed) {
      child.stdin.write(`${JSON.stringify(v)}\n`)
    }
  }
  let queued = ''
  let pending = initial
  let id = 2
  const notify = (method: string, params: unknown) => send({ method, params, id: ++id })
  const ask = sendQueue(sendContent, receive, () => closed)
  async function sendContent(text: string, files: Stored[] = []) {
    if (claude) {
      send({
        type: 'user',
        message: { role: 'user', content: await content(text, files, folder, true) },
        parent_tool_use_id: null,
        session_id: ''
      })
    } else if (thread) {
      const input = await content(text, files, folder, false)
      if (!closed) {
        notify('turn/start', {
          threadId: thread,
          input,
          ...(node.effort ? { effort: node.effort } : {})
        })
        receive({ submitted: true })
      }
    } else {
      queued = text
      pending = files
    }
  }
  const limits = limitsReader(send)
  const startup = new Map<string, string>()
  const context = claudeContext()
  function handle(f: Frame) {
    if (claude && seeking && f.session_id && f.session_id !== resume) {
      receive({ rejected: true })
      return
    }
    if (
      claude
        ? ['user', 'assistant', 'system', 'result'].includes(f.type ?? '')
        : f.params?.item || f.method === 'turn/plan/updated' || f.method?.startsWith('process/')
    ) {
      receive({ native: f, context: claude ? context(f) : undefined })
    }
    if (claude && f.type === 'system' && Array.isArray(f.mcp_servers)) {
      receive({ connectors: servers(f.mcp_servers) })
    }
    if (
      !claude &&
      f.method === 'mcpServer/startupStatus/updated' &&
      f.params?.name &&
      f.params.status
    ) {
      startup.set(f.params.name, f.params.status)
      receive({ connectors: servers(Array.from(startup, ([name, status]) => ({ name, status }))) })
      return
    }
    if (!claude && !f.method && f.id === 0) {
      const data = f.result as Parameters<typeof observe>[1] | undefined
      const valid = data && !f.error && observe('codex', data)
      limits.reply(!!valid)
      return
    }
    if (claude) {
      if (seeking && f.type === 'result' && f.is_error) {
        receive({ rejected: true })
        return
      }
      if (
        (f.type === 'system' && f.subtype === 'init') ||
        f.type === 'assistant' ||
        f.type === 'control_request'
      ) {
        seeking = false
        if (f.session_id || f.model) {
          thread ||= f.session_id || ''
          receive({ conversation: f.session_id, model: f.model })
        }
      }
      claudeFrame(f, receive, send)
      return
    }
    if (seeking && f.id === 2 && f.error && !/approval|permission|sandbox/i.test(f.error.message)) {
      receive({ rejected: true })
      return
    }
    if (f.error) {
      receive({
        failure: 'Codex could not finish. Check sign in, model and permissions in the terminal.'
      })
      return
    }
    if (f.id === 1 && !f.method) {
      send({ method: 'initialized', params: {} })
      send({
        id: 2,
        method: resume ? 'thread/resume' : 'thread/start',
        params: {
          ...(resume ? { threadId: resume } : {}),
          cwd: providerPath(folder),
          ...permissions,
          ...(node.model ? { model: node.model } : {})
        }
      })
    } else if (f.id === 2 && !f.method && typeof f.result === 'object' && f.result?.thread) {
      const reviewer = f.result.approvalsReviewer ?? 'user'
      if (
        permissions.approvalsReviewer &&
        reviewer !== permissions.approvalsReviewer &&
        !(autoReview && reviewer === 'guardian_subagent')
      ) {
        receive({
          failure:
            'Codex could not use the review setting. Check your Codex version and permissions.'
        })
        return
      }
      thread = f.result.thread.id
      if (resume && thread !== resume) {
        receive({ rejected: true })
        return
      }
      seeking = false
      receive({ conversation: thread })
      if (f.result.reasoningEffort && !node.effort) {
        receive({ effort: f.result.reasoningEffort })
      }
      if (f.result.model) {
        receive({ model: f.result.model })
      }
      if (prompt || queued || pending.length) {
        ask(prompt || queued, pending)
        pending = []
      }
    }
    if (f.method === 'account/rateLimits/updated' && f.params) {
      observe('codex', f.params)
    }
    if (f.method === 'thread/tokenUsage/updated') {
      const usage = f.params?.tokenUsage
      if (usage?.modelContextWindow && usage.last?.totalTokens != null) {
        receive({
          context: Math.min(
            100,
            Math.round((100 * usage.last.totalTokens) / usage.modelContextWindow)
          )
        })
      }
    }
    codexActivity(f, receive)
    if (f.method === 'turn/completed') {
      receive(
        f.params?.turn?.status === 'completed'
          ? { done: true }
          : {
              failure: 'Turn stopped or failed.',
              expectedEnd: f.params?.turn?.status === 'interrupted'
            }
      )
    }
    codexApproval(f, receive, send)
  }
  function failed() {
    if (!closed) {
      stop()
      receive(
        seeking
          ? { rejected: true }
          : { failure: 'Provider stopped. Check the terminal program and login.' }
      )
    }
  }
  child.on('error', failed).on('close', failed)
  child.stdin.on('error', failed)
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (closed) {
      return
    }
    try {
      handle(JSON.parse(line))
    } catch {
      failed()
    }
  })
  if (claude) {
    if (prompt || initial.length) {
      ask(prompt, initial)
    }
  } else {
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'director', title: 'Director', version: '1.0.0' } }
    })
  }
  return {
    token,
    inbox: undefined,
    screen: undefined,
    ask,
    stop,
    readLimits: limits.read,
    identify: tracking.identify,
    ...life
  }
}
