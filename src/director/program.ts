import { terminalReport } from './terminal-report'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { StringDecoder } from 'node:string_decoder'
import { launchProgram } from './runtime'
import { options } from './program-options'
import { register, remember, tool, transcript, type Hook } from './program-events'
import { hookName, recorder, helperDiagnostic } from './signals'
import { servers } from './connectors-data'
import { programScreen } from './program-screen'
import { programPort } from './program-io'
import { jobRows, reportJob } from '../main/memory/map-computer'
import { registerAgentProcess, noteAgentProcessChat } from '../main/memory/agent-process-registry'
import type { Chat } from './shared'
import type { Event } from './provider'

export function program(
  folder: string,
  node: Chat,
  task: string,
  receive: (e: Event) => void,
  resume?: string,
  role = ''
) {
  const token = randomUUID(),
    screen = randomUUID()
  const id = resume || randomUUID()
  const report = terminalReport(node, folder, token, id)
  const child = launchProgram(
    folder,
    node.agent,
    options(node, id, folder, resume),
    'interactive',
    token,
    !!node.nativeCheck
  )
  const unlink = child.pid ? registerAgentProcess(child.pid) : () => {}
  if (child.pid) {
    noteAgentProcessChat(child.pid, node.id)
  }
  let closed = false,
    conversation = resume || (node.agent === 'claude' ? id : '')
  const finished = new Promise<boolean>((resolve) => {
    child.once('exit', (code) => resolve(code === 0))
    child.once('error', () => resolve(false))
  })
  const record = recorder(screen)
  const guard = programScreen(
    task,
    (event) => {
      if (event.screenState === 'timeout') {
        report.timeout(buffer)
      } else if (event.screenState === 'opening') {
        node.terminalIssue = undefined
      }
      receive(event)
    },
    (frame) => {
      if (!closed) {
        child.stdin.write(`${JSON.stringify(frame)}\n`)
      }
    },
    () => closed || child.stdout.readableLength > 0,
    record,
    node.agent
  )
  let buffer = ''
  let output: ((data: string) => void) | undefined
  const detach = programPort(screen, (c, send) => {
    if (c.action === 'attach') {
      output = send
      if (buffer) {
        send(buffer)
      }
    } else {
      guard.send(c)
    }
  })
  const decoder = new StringDecoder('utf8')
  child.stdout.on('data', (chunk: Buffer) => {
    if (closed) {
      return
    }
    if (!buffer) {
      record('terminal output received')
    }
    report.feed(chunk)
    guard.feed(chunk)
    const text = decoder.write(chunk)
    buffer = (buffer + text).slice(-1048576)
    output?.(text)
  })
  let turn: { prompt?: string; id?: string } | undefined
  let started = false
  const off = register(token, (f) => handleHook(f).finally(guard.check))
  async function handleHook(f: Hook) {
    const name = f.hook_event_name
    record(`hook ${hookName(name)}`)
    if (closed || !name) {
      return
    }
    if (name === 'SessionStart' && f.source === 'compact') {
      return
    }
    if (conversation && f.session_id !== conversation) {
      record('ignored: session mismatch')
      if (name === 'SessionStart') {
        receive({ failure: 'Session ID changed. Continue from the saved session.' })
      }
      return
    }
    if (!conversation && name !== 'SessionStart') {
      return
    }
    if (Array.isArray(f.mcp_servers)) {
      receive({ connectors: servers(f.mcp_servers) })
    }
    if (name === 'StatusLine') {
      if (
        node.agent === 'claude' &&
        f.context != null &&
        Number.isFinite(f.context) &&
        f.context >= 0 &&
        f.context <= 100
      ) {
        receive({ context: Math.round(f.context) })
      }
      return
    }
    if (!remember(node, f)) {
      record('ignored: duplicate event')
      return
    }
    conversation = f.session_id
    if (name === 'SessionStart') {
      if (started) {
        return
      }
      started = true
      receive({ conversation })
      guard.event(name)
      return role
    } else if (name === 'SubagentStart' || name === 'SubagentStop') {
      if (f.agent_id) {
        const stop = name === 'SubagentStop'
        receive({
          native: {
            type: 'system',
            subtype: stop ? 'task_notification' : 'task_started',
            task_id: f.agent_id,
            status: stop ? 'completed' : 'running',
            description: f.agent_type || 'Agent',
            model: f.model
          }
        })
      }
      return
    } else if (name === 'UserPromptSubmit') {
      turn = { prompt: f.prompt, id: f.turn_id }
      const submitted = f.prompt ?? node.outgoing?.text
      if (submitted) {
        receive({ user: submitted })
      }
    } else if (name === 'Stop') {
      if (!turn || (turn.id && f.turn_id && turn.id !== f.turn_id)) {
        record('ignored: no matching turn')
        return
      }
      const submitted = turn.prompt
      turn = undefined
      const reply = await transcript(node, folder, f, submitted).catch(() => undefined)
      if (closed) {
        return
      }
      for (const part of reply ?? []) {
        receive({ say: part.text, beforeTool: part.beforeTool, conversation })
      }
      const last = f.last_assistant_message
      if (
        last?.trim() &&
        !reply?.some((p) => p.text.trim() === last.trim()) &&
        reply
          ?.map((p) => p.text)
          .join('\n')
          .trim() !== last.trim()
      ) {
        receive({ say: last, conversation })
      }
      receive({ done: true })
    } else if (name === 'PreToolUse' || name.startsWith('PostToolUse')) {
      receive(tool(f))
      if (
        name === 'PreToolUse' &&
        f.tool_name === 'TodoWrite' &&
        Array.isArray(f.tool_input?.todos)
      ) {
        receive({
          native: {
            type: 'assistant',
            message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: f.tool_input }] }
          }
        })
      }
      if (
        name === 'PreToolUse' &&
        f.tool_name === 'update_plan' &&
        Array.isArray(f.tool_input?.plan)
      ) {
        receive({ native: { method: 'turn/plan/updated', params: { plan: f.tool_input.plan } } })
      }
    } else if (name === 'Notification') {
      if (f.notification_type === 'idle_prompt') {
        if (started && !turn) {
          guard.event('idle_prompt')
        }
        return
      }
      if (
        f.notification_type &&
        ![
          'permission_prompt',
          'elicitation_dialog',
          'elicitation_url_dialog',
          'agent_needs_input'
        ].includes(f.notification_type)
      ) {
        return
      }
    }
    guard.event(name)
  }
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (closed || !child.pid || report.command(line)) {
      return
    }
    const diagnostic = helperDiagnostic(line)
    if (diagnostic) {
      record(diagnostic)
      report.diagnostic(diagnostic)
      return
    }
    const tasks = reportJob(child.pid, line)
    if (tasks != null && tasks !== node.tasks) {
      receive({ tasks })
    }
  })
  function stop() {
    if (closed) {
      return
    }
    closed = true
    guard.close()
    detach()
    off()
    unlink()
    if (child.pid) {
      jobRows.delete(child.pid)
    }
    child.stdin.end()
    const timeout = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill()
      }
    }, 3800)
    timeout.unref()
    child.once('exit', () => clearTimeout(timeout))
  }
  function ended() {
    if (!closed) {
      stop()
      record(`terminal closed, exit ${child.exitCode}`)
      receive({ failure: report.ended(buffer, child.exitCode) })
    }
  }
  child.on('close', ended)
  child.stdin.on('error', () => record('terminal input closed'))
  return {
    screen,
    token,
    stop,
    ask: guard.ask,
    retry: guard.retry,
    readLimits: async () => false,
    finish: async () => {
      stop()
      return Promise.race([finished, new Promise<boolean>((r) => setTimeout(() => r(false), 4200))])
    }
  }
}
