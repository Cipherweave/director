import { claudeFrame } from './claude'
import type { Frame } from './frame'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { launchProgram, providerPath, portable, stopProgram } from './runtime'
import { jobRows, reportJob } from '../main/memory/map-computer'
import { registerAgentProcess, noteAgentProcessChat } from '../main/memory/agent-process-registry'
import { activity } from './activity'
import { observe } from './usage'
import type { Chat } from './shared'

export type Event = {
  conversation?: string
  rejected?: boolean
  say?: string
  note?: string
  command?: string
  effort?: string
  tasks?: number
  done?: boolean
  failure?: string
  question?: string
  answer?: (ok: boolean) => void
  context?: number
  model?: string
}
export function provider(
  folder: string,
  node: Chat,
  prompt: string,
  receive: (e: Event) => void,
  resume?: string
) {
  let seeking = !!resume
  const token = randomUUID()
  const claude = node.agent === 'claude'
  const args = claude
    ? [
        '-p',
        ...(resume ? ['--resume', resume] : []),
        '--verbose',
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
  let thread = '',
    id = 2
  const notify = (method: string, params: unknown) => send({ method, params, id: ++id })
  function ask(text: string) {
    if (claude) {
      send({
        type: 'user',
        message: { role: 'user', content: text },
        parent_tool_use_id: null,
        session_id: ''
      })
    } else if (thread) {
      notify('turn/start', {
        threadId: thread,
        input: [{ type: 'text', text }],
        ...(node.effort ? { effort: node.effort } : {})
      })
    } else {
      throw new Error('Wait for the provider to connect.')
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
  function handle(f: Frame) {
    if (!claude && !f.method && f.id === 0) {
      const data = f.result as Parameters<typeof observe>[1] | undefined
      if (data && !f.error) {
        observe('codex', data)
      }
      limitsReply?.(!!data?.rateLimits || !!data?.rateLimitsByLimitId)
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
      ask(prompt)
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
    const item = f.params?.item
    if (f.method === 'item/completed' && item?.type === 'agentMessage') {
      receive({ say: item.text })
    }
    if (f.method === 'item/started' && item?.type === 'commandExecution') {
      const action = item.commandActions?.[0]
      const description =
        action?.type === 'read'
          ? `Read ${action.name ?? 'file'}`
          : action?.type === 'search'
            ? `Search for ${action.query ?? 'text'}`
            : undefined
      receive(activity('Bash', { description, command: item.command }))
    } else if (f.method === 'item/started' && item?.type === 'fileChange') {
      receive(activity('fileChange', { command: item.changes?.map((x) => x.path).join('\n') }))
    } else if (f.method === 'item/started' && item?.type === 'webSearch') {
      receive(activity('webSearch', { query: item.query }))
    }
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
    ask(prompt)
  } else {
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'director', title: 'Director', version: '1.0.0' } }
    })
  }
  return {
    token,
    ask,
    stop,
    readLimits,
    finish: async () => {
      stop()
      return Promise.race([finished, new Promise<boolean>((r) => setTimeout(() => r(false), 3800))])
    }
  }
}
