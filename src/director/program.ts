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
  const child = launchProgram(
    folder,
    node.agent,
    options(node, id, role, resume),
    'interactive',
    token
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
        buffer = ''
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
    if (output) {
      output(text)
    } else {
      buffer = (buffer + text).slice(-1048576)
    }
  })
  let pendingUser = task.replace(/[\r\n]+/g, " ").trim()
  let turn: { prompt?: string; id?: string } | undefined
  const off = register(token, async (f) => {
    const name = f.hook_event_name
    if (closed || !name) {
      return
    }
    if (conversation && f.session_id !== conversation) {
      if (name === 'SessionStart') {
        receive({failure: 'Session ID changed. Continue from the saved session.'})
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
      receive({ conversation })
    } else if (name === 'UserPromptSubmit') {
      turn = {prompt: f.prompt, id:f.turn_id}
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
      const text = f.last_assistant_message || reply
      if (typeof text !== 'string' || !text.trim()) {
        guard.missing()
        return
      }
      receive({ say: text, conversation })
      receive({ done: true })
    } else if (name === 'PreToolUse' || name.startsWith('PostToolUse')) {
      receive(tool(f))
    } else if (name === 'Notification' && f.notification_type !== 'permission_prompt') {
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
