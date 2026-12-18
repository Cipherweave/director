import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { StringDecoder } from 'node:string_decoder'
import { launchProgram } from './runtime'
import { options } from './program-options'
import { register, remember, tool, transcript } from './program-events'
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
  const child = launchProgram(folder, node.agent, options(node, id, resume), 'interactive', token)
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
  const guard = programScreen(
    node,
    task,
    receive,
    (frame) => {
      if (!closed) {
        child.stdin.write(`${JSON.stringify(frame)}\n`)
      }
    },
    () => closed || child.stdout.readableLength > 0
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
    guard.feed(chunk)
    const text = decoder.write(chunk)
    buffer = (buffer + text).slice(-1048576)
    output?.(text)
  })
  let pendingUser = task.replace(/[\r\n]+/g, ' ').trim()
  let turn: { prompt?: string; id?: string } | undefined
  let started = false
  const off = register(token, async (f) => {
    const name = f.hook_event_name
    if (closed || !name) {
      return
    }
    if (name === 'SessionStart' && f.source === 'compact') {
      return
    }
    if (conversation && f.session_id !== conversation) {
      if (name === 'SessionStart') {
        receive({ failure: 'Session ID changed. Continue from the saved session.' })
      }
      return
    }
    if (!conversation && name !== 'SessionStart') {
      return
    }
    if (!remember(node, f)) {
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
      if (f.prompt && pendingUser !== f.prompt) {
        receive({ user: f.prompt })
      }
      pendingUser = ''
    } else if (name === 'Stop') {
      if (!turn || (turn.id && f.turn_id && turn.id !== f.turn_id)) {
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
    } else if (name === 'Notification' && f.notification_type === 'idle_prompt') {
      return
    }
    guard.event(name)
  })
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (closed || !child.pid) {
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
      receive({ failure: 'Program closed. Open Terminal to continue.' })
    }
  }
  child.on('close', ended).on('error', ended)
  child.stdin.on('error', ended)
  return {
    screen,
    token,
    stop,
    ask(text: string) {
      guard.ask(text)
      pendingUser = text.replace(/[\r\n]+/g, ' ').trim()
    },
    readLimits: async () => false,
    finish: async () => {
      stop()
      return Promise.race([finished, new Promise<boolean>((r) => setTimeout(() => r(false), 4200))])
    }
  }
}
