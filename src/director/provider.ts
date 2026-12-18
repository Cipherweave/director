import type { Frame } from './frame'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { registerAgentProcess, noteAgentProcessChat } from '../main/memory/agent-process-registry'
import { activity } from './activity'
import { observe } from './usage'
import type { Chat } from './shared'

export type Event = {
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
export function provider(folder: string, node: Chat, prompt: string, receive: (e: Event) => void) {
  const token = randomUUID()
  const claude = node.agent === 'claude'
  const args = claude
    ? [
        '-p',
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
  const child = spawnProcess({
    program: '/usr/bin/python3',
    args: [
      '-I',
      join(process.env.ORCA_MAP_ROOT!, '../bin/supervise.py'),
      join(process.env.ORCA_MAP_ROOT!, 'programs', node.agent),
      ...args
    ],
    env: { ...process.env, DIRECTOR_CALLER: token },
    cwd: folder,
    stdio: ['pipe', 'pipe', 'pipe', 'pipe']
  })
  let closed = false
  const status = child.stdio[3]
  if (status && 'read' in status) {
    createInterface({ input: status }).on('line', (line) => {
      if (!closed) {
        receive({ tasks: Number(line) })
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
    child.kill()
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
      if (f.type === 'system' && f.subtype === 'init' && f.model) {
        receive({ model: f.model })
      }
      if (f.type === 'rate_limit_event') {
        observe('claude', f)
      }
      if (f.type === 'assistant') {
        for (const part of f.message?.content ?? []) {
          if (part.type === 'text' && part.text) {
            receive({
              say: part.text,
              model: f.message?.model
            })
          }
          if (part.type === 'tool_use') {
            receive(activity(part.name ?? 'tool', part.input))
          }
        }
      }
      if (f.type === 'result') {
        receive(
          f.is_error
            ? { failure: 'Claude could not finish. Check sign in and permissions in the terminal.' }
            : { done: true }
        )
      }
      if (f.type === 'control_request') {
        const request = f.request
        if (request?.subtype !== 'can_use_tool') {
          send({
            type: 'control_response',
            response: { subtype: 'error', request_id: f.request_id, error: 'Unsupported request' }
          })
          return
        }
        receive({
          question: `Allow ${request.tool_name}? ${JSON.stringify(request.input)}`,
          answer: (ok) =>
            send({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: f.request_id,
                response: ok
                  ? { behavior: 'allow', updatedInput: request.input }
                  : { behavior: 'deny', message: 'Declined by user' }
              }
            })
        })
      }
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
        method: 'thread/start',
        params: { cwd: folder, ...(node.model ? { model: node.model } : {}) }
      })
    } else if (f.id === 2 && !f.method && typeof f.result === 'object' && f.result?.thread) {
      thread = f.result.thread.id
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
      receive({ failure: 'Provider stopped. Check the terminal program and login.' })
    }
  }
  child.on('error', failed).on('close', failed)
  child.stdin.on('error', failed)
  child.stderr.resume()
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
