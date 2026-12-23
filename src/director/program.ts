import { lifetime } from './program-lifetime'
import { DENY, register } from './hook-channel'
import { relayedHook } from './hook-relay'
import { countCompactions } from './compactions'
import { screenTail } from './screen-tail'
import { terminalReport, turnTrouble } from './terminal-report'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { StringDecoder } from 'node:string_decoder'
import { closeTerminal, launchProgram } from './runtime'
import { statusContext } from './usage'
import { terminalContent } from './upload'
import { options } from './program-options'
import { ASKS, restoreHistory, remember, tool, transcript, type Hook } from './program-events'
import { replies } from './program-replies'
import { promptOrigin } from './prompt-origin'
import { drafts } from './growing'
import { hookName, recorder } from './signals'
import { connected } from './connectors-data'
import { programScreen } from './program-screen'
import { programPort } from './program-io'
import { jobRows } from '../main/memory/map-computer'
import { childSession, programObserver } from './program-observe'
import { handing } from './hand-in'
import { uncovers } from './resume'
import { codexReviews } from './codex-review'
import { subagentRoom } from './subagent-room'
import { chatProcess } from '../main/memory/agent-process-registry'
import type { Turns } from './hooks'
import type { Chat, Stored } from './shared'
import type { Event } from './provider'

export function program(
  folder: string,
  node: Chat,
  task: string,
  receive: (e: Event) => void,
  resume?: string,
  role = '',
  turns?: Turns,
  autoReview?: boolean
) {
  const [token, screen, id] = [randomUUID(), randomUUID(), resume || randomUUID()]
  const report = terminalReport(node, folder, token, id)
  const child = launchProgram(
    folder,
    node.agent,
    options(node, id, folder, resume, autoReview),
    'interactive',
    token,
    !!node.nativeCheck
  )
  const began = Date.now()
  const tracking = chatProcess(child.pid ?? 0, node.id)
  const unlink = tracking.unlink
  let closed = false,
    started = false,
    conversation = resume || (node.agent === 'claude' ? id : '')
  const life = lifetime(child, stop, 4200)
  const record = recorder(screen)
  const guard = programScreen(
    task,
    (event) => {
      if (event.screenState === 'timeout') {
        report.timeout(tail.text())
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
    node.agent,
    !!node.parent
  )
  const [tail, uncover] = [screenTail(), uncovers(node, () => !closed && receive({}))]
  const port = programPort(screen, guard, tail, node)
  const decoder = new StringDecoder('utf8')
  child.stdout.on('data', (chunk: Buffer) => {
    if (closed) {
      return
    }
    report.feed(chunk)
    guard.feed(chunk)
    const text = decoder.write(chunk)
    port.write(text)
    uncover(text)
  })
  const seen = programObserver(node, folder, receive, () => closed)
  const subRoom = subagentRoom(node, folder, () => turns?.settings?.())
  const said = replies(node, folder)
  const reviewer = node.agent === 'codex' ? codexReviews(node, folder) : undefined
  const asked = promptOrigin(node, folder, receive, () => closed)
  const draft = drafts(receive)
  let turn: { prompt?: string; id?: string } | undefined
  const handed = handing(node, folder, record, () => !closed && receive({ handed: true }))
  const off = register(token, (f) =>
    f.hook_event_name === 'DirectorWait'
      ? Promise.resolve(turns?.wait?.(f))
      : handleHook(f).finally(guard.check)
  )
  /** Its conversation, also to the host: that one belongs to this program alone. */
  function follow(session: string) {
    void (session !== conversation && child.stdin.write(`${JSON.stringify({ chat: session })}\n`))
    conversation = session
  }
  async function handleHook(f: Hook) {
    if (node.reloading && f.hook_event_name === 'PreToolUse') {
      return DENY
    }
    if (f.hook_event_name === 'MessageDisplay') {
      return void (!closed && f.session_id === conversation && draft(f))
    }
    // Claude says this instead of Stop when a limit or a sign in ended the turn.
    const trouble = f.hook_event_name === 'StopFailure' ? turnTrouble(f.error) : undefined
    const name = trouble ? 'Stop' : f.hook_event_name
    record(`hook ${hookName(name)}`)
    if (closed || !name) {
      return
    }
    if (name === 'SessionStart' && f.source === 'compact') {
      if (conversation === f.session_id && !f.agent_id && remember(node, f)) {
        await countCompactions(node, folder, f).catch(() => undefined)
        receive({ compacted: true })
        // Its guide was only in what the program just summed up.
        return role
      }
      return
    }
    if (childSession(node.agent, conversation, f)) {
      if (remember(node, f)) {
        turns?.note?.(f)
        const deny = name === 'PreToolUse' ? await turns?.edit?.(f) : undefined
        if (deny && typeof deny !== 'string') {
          return deny
        }
        const room = await subRoom.hook(f)
        if (room && 'deny' in room) {
          return room
        }
        await seen.hook(f)
        return room ?? deny
      }
      return subRoom.duplicate(f)
    }
    if (name === 'SessionStart' && started && f.session_id !== conversation) {
      // /clear and /resume inside the program: the same agent with another saved conversation.
      record(`new conversation after ${f.source === 'clear' ? 'clear' : 'resume'}`)
      follow(f.session_id)
      node.transcript = f.transcript_path
        ? { session: f.session_id, path: f.transcript_path }
        : undefined
      node.history = undefined
      node.transcriptCursor = undefined
      handed.forget()
      asked.forget()
      turn = undefined
      said.start(undefined, f.session_id)
      receive({ conversation, context: 0, cleared: true })
      guard.event(name)
      return role
    }
    if (conversation && f.session_id !== conversation) {
      if (name === 'SessionStart' && resume && !started) {
        receive({ rejected: true, failure: 'The program opened a different chat.' })
        return DENY
      }
      record('ignored: session mismatch')
      return
    }
    if (!conversation && name !== 'SessionStart') {
      return
    }
    connected(f, receive)
    if (name === 'StatusLine') {
      return statusContext(node.agent, f, receive)
    }
    if (!remember(node, f)) {
      record('ignored: duplicate event')
      return subRoom.duplicate(f)
    }
    follow(f.session_id)
    turns?.note?.(f)
    const word = name === 'PreToolUse' ? await turns?.edit?.(f) : undefined
    if (word && typeof word !== 'string') {
      return word
    }
    const room = await subRoom.hook(f)
    if (room && 'deny' in room) {
      return room
    }
    if (f.transcript_path && !f.agent_id) {
      node.transcript = { session: f.session_id, path: f.transcript_path }
    }
    if (name === 'SessionStart' || name === 'Stop') {
      await countCompactions(node, folder, f).catch(() => undefined)
      if (closed) {
        return
      }
    }
    await seen.hook(f)
    await asked.before(f)
    if (name === 'SessionStart') {
      if (started) {
        return
      }
      started = true
      await (resume && restoreHistory(node, folder, f).catch(() => undefined))
      if (closed) {
        return
      }
      const model =
        f.model && /^claude-[a-z0-9.-]+(?:\[1m\])?$/i.test(f.model) ? f.model : undefined
      receive({ conversation, reported: model ? { model } : undefined })
      guard.event(name)
      return role
    } else if (name === 'SubagentStart' || name === 'SubagentStop') {
      return
    } else if (name === 'UserPromptSubmit') {
      await handed.settle(f)
      if (node.reloading) {
        receive({ received: f.prompt ?? '' })
      }
      turn = { prompt: f.prompt, id: f.turn_id }
      said.start(f.prompt, f.session_id)
      await asked.heard(f)
      guard.event(name, f.prompt)
      return !closed && !f.agent_id ? turns?.start(f) : undefined
    } else if (name === 'Stop') {
      await handed.settle(f)
      if (!turn) {
        // A turn the program began by itself (a finished helper woke it) still ends here.
        record('turn ended without a prompt of ours')
        turns?.end?.()
        receive({ ended: { answer: f.last_assistant_message } })
        guard.event(name)
        return
      }
      if (turn.id && f.turn_id && turn.id !== f.turn_id) {
        record('ignored: no matching turn')
        return
      }
      const submitted = turn.prompt
      turn = undefined
      const reply = await transcript(node, folder, f, submitted).catch(() => undefined)
      if (closed) {
        return
      }
      for (const part of said.rest(reply, f)) {
        receive({ say: part.text, beforeTool: part.beforeTool, conversation })
      }
      turns?.end?.()
      const answer = f.last_assistant_message ?? reply?.at(-1)?.text
      receive({ done: true, trouble, ended: { answer } })
    } else if (name === 'PreToolUse' || name.startsWith('PostToolUse')) {
      // A sub agent edits for the row it belongs to.
      if (!f.agent_id) {
        // What it wrote before this step appears before it, as it is written.
        for (const part of await said.read(f).catch(() => [])) {
          receive({ say: part.text, beforeTool: part.beforeTool, conversation })
        }
        if (!closed) {
          receive(tool(f))
          guard.event(name)
          if (name.startsWith('PostToolUse')) {
            return [handed.step(), turns?.step(f)].filter(Boolean).join('\n\n') || undefined
          }
        }
        return room ?? word
      }
      if (room || word) {
        guard.event(name)
        return room ?? word
      }
    } else if (name === 'Notification') {
      if (f.notification_type === 'idle_prompt') {
        // The screen guard decides: mid turn it believes this only once the busy line is gone.
        return started ? guard.event('idle_prompt') : undefined
      }
      if (f.notification_type && !ASKS.has(f.notification_type)) {
        return
      }
    }
    const reviewed = name === 'PermissionRequest' && (await reviewer?.(f))
    guard.event(reviewed ? 'AutoReview' : name)
  }
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (!relayedHook(line, token, child.stdin, closed)) {
      seen.lineReceived(line, child.pid ?? 0, report, record)
    }
  })
  function stop() {
    if (closed) {
      return
    }
    closed = true
    subRoom.close()
    seen.stop()
    guard.close()
    port.close()
    off()
    unlink()
    jobRows.delete(child.pid ?? 0)
    closeTerminal(child)
  }
  function ended() {
    if (!closed) {
      stop()
      record(`terminal closed, exit ${child.exitCode}; host said: ${report.strays() || 'nothing'}`)
      const restart = report.flaked(tail.text(), child.exitCode, began)
      const failure = report.ended(tail.text(), child.exitCode)
      const rejected = !!resume && !started && report.noChat(tail.text())
      receive({ failure, restart, rejected, gone: report.gone() })
    }
  }
  child.on('close', ended)
  child.stdin.on('error', () => record('terminal input closed'))
  return {
    screen,
    token,
    stop,
    ask(text: string, files: Stored[] = []) {
      const input = terminalContent(text, files, folder, node.agent === 'claude')
      guard.ask(input.text, input.images)
    },
    retry: guard.retry,
    readLimits: async () => false,
    identify: tracking.identify,
    ...life
  }
}
