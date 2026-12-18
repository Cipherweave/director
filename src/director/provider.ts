import { claudeContext } from './native'
import { servers } from './connectors-data'
import { program } from './program'
import { claudeFrame } from './claude'
import type { Frame } from './frame'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { launchProgram, providerPath, portable, stopProgram } from './runtime'
import { jobRows, reportJob } from '../main/memory/map-computer'
import { registerAgentProcess, noteAgentProcessChat } from '../main/memory/agent-process-registry'
import { codexActivity } from './activity'
import { observe } from './usage'
import { content } from './upload'
import type { Stored, Chat } from './shared'

import type { Event } from './frame'
export type { Event } from './frame'
export function provider(
  folder: string,
  node: Chat,
  prompt: string,
  receive: (e: Event) => void,
  resume?: string,
  role?: string,
  initial: Stored[] = []
) {
  if (node.interactive) {
    return program(folder, node, prompt, receive, resume, role)
  }
  let seeking = !!resume
  const token = randomUUID()
  const claude = node.agent === 'claude'
  const args = claude
    ? [
        '-p',
        ...(resume ? ['--resume', resume] : []),
        '--verbose',
        '--include-partial-messages',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--permission-prompt-tool',
        'stdio',
        ...(node.model ? ['--model', node.model] : []),
        ...(node.effort ? ['--effort', node.effort] : [])
      ]
    : ['app-server', '--listen', 'stdio://']
  const child = launchProgram(folder, node.agent, args, 'session', token)
  let closed = false
  const status = portable ? child.stderr : child.stdio[3]
  if (status && 'read' in status) {
    createInterface({ input: status }).on('line', (line) => {
      if (closed || !child.pid) {
        return
      }
      const tasks = reportJob(child.pid, line)
      if (tasks != null && tasks !== (node.tasks ?? 0)) {
        receive({ tasks })
      }
    })
  }
  const finished = new Promise<boolean>((resolve) => {
    child.once('exit', (code) => resolve(code === 0))
    child.once('error', () => resolve(false))
  })
  const unlink = child.pid ? registerAgentProcess(child.pid) : () => {}
  if (child.pid) {
    noteAgentProcessChat(child.pid, node.id)
  }
  function stop() {
    if (closed) {
      return
    }
    closed = true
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
  let thread = '',
    id = 2
  const notify = (method: string, params: unknown) => send({ method, params, id: ++id })
  function ask(text: string, files: Stored[] = []) {
    if (claude) {
      send({
        type: 'user',
        message: { role: 'user', content: content(text, files, folder, true) },
        parent_tool_use_id: null,
        session_id: ''
      })
    } else if (thread) {
      notify('turn/start', {
        threadId: thread,
        input: content(text, files, folder, false),
        ...(node.effort ? { effort: node.effort } : {})
      })
    } else {
      queued = text
      pending = files
    }
  }
  let limitsReply: ((ok: boolean) => void) | undefined
  function readLimits() {
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        limitsReply = undefined
        resolve(false)
      }, 12000)
      limitsReply = (ok) => {
        clearTimeout(timer)
        limitsReply = undefined
        resolve(ok)
      }
      send({ method: 'account/rateLimits/read', id: 0 })
    })
  }
  const startup = new Map<string, string>()
  const context = claudeContext()
  function handle(f: Frame) {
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
      limitsReply?.(!!valid)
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
          receive({ conversation: f.session_id, model: f.model })
        }
      }
      claudeFrame(f, receive, send)
      return
    }
    if (seeking && f.id === 2 && f.error) {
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
          ...(node.model ? { model: node.model } : {})
        }
      })
    } else if (f.id === 2 && !f.method && typeof f.result === 'object' && f.result?.thread) {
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
          : { failure: 'Turn stopped or failed.' }
      )
    }
    if (f.method && f.id != null) {
      if (
        ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(
          f.method
        )
      ) {
        receive({
          question: JSON.stringify(f.params),
          answer: (ok) => send({ id: f.id, result: { decision: ok ? 'accept' : 'decline' } })
        })
      } else {
        send({ id: f.id, error: { code: -32601, message: 'Unsupported request' } })
      }
    }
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
  if (!portable) {
    child.stderr.resume()
  }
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
    screen: undefined,
    ask,
    stop,
    readLimits,
    finish: async () => {
      stop()
      return Promise.race([finished, new Promise<boolean>((r) => setTimeout(() => r(false), 3800))])
    }
  }
}
