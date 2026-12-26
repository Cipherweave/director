import { job } from './job-marks'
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
import {
  ASKS,
  restoreHistory,
  remember,
  tool,
  transcript,
  transcriptPath,
  type Hook
} from './program-events'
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
import { inbox } from './inbox'
import { commandIn, isTyped, lengthOf, notThere, rowsFrom, stillUnread, type Place } from './unread'
import { settleTyped } from './typed-before'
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
  const claude = node.agent === 'claude'
  const saved = (p: Omit<Place, 'bytes'>) =>
    transcriptPath(node, folder, { session_id: p.session, transcript_path: p.path })
  /** The saved chat of its conversation as it is now. One that is not written yet is empty. */
  async function place(): Promise<Place | undefined> {
    const chat = claude ? node.transcript : undefined
    const path = chat && (await saved(chat).catch(notThere))
    return chat && { ...chat, bytes: path ? await lengthOf(path) : 0 }
  }
  async function rows(from: Place, wanted?: (line: string) => boolean) {
    const path = await saved(from).catch(notThere)
    return path ? rowsFrom(path, from.bytes, wanted) : []
  }
  /** Before this place Claude had read everything that this program gave it. */
  let read: Place | undefined
  /** Where the last words were typed. */
  let typed: Place | undefined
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
    !!node.parent,
    {
      /** What is typed next stands behind this. A disk that does not answer holds nothing up. */
      async place(ours = true) {
        // An earlier place would take the row of an earlier command for that of this one.
        typed = undefined
        const late = new Promise<undefined>((done) => setTimeout(() => done(undefined), 2000))
        typed = await Promise.race([place(), late]).catch(() => undefined)
        if (ours && node.outgoing) {
          node.outgoing.in = typed
        }
      },
      async taken() {
        const [o, from] = [node.outgoing, typed]
        const all = o && from ? await rows(from) : []
        const own = all.find((r) => r.as === 'queued' && (!r.text || isTyped(r.text, o!)))
        return own && node.outgoing === o ? own.text || (o!.words ?? o!.text) : undefined
      },
      command: async () =>
        typed && commandIn(await rows(read?.session === typed.session ? read : typed), typed.bytes)
    }
  )
  const [tail, uncover] = [screenTail(), uncovers(node, () => !closed && receive({}))]
  const port = programPort(screen, guard, tail, node)
  const decoder = new StringDecoder('utf8')
  child.stdout.on('data', (chunk: Buffer) => {
    if (closed) {
      return
    }
    job('program output', () => {
      report.feed(chunk)
      guard.feed(chunk)
      const text = decoder.write(chunk)
      port.write(text)
      uncover(text)
    })
  })
  const seen = programObserver(node, folder, receive, () => closed)
  const subRoom = subagentRoom(node, folder, () => turns?.settings?.())
  const said = replies(node, folder)
  const reviewer = node.agent === 'codex' ? codexReviews(node, folder) : undefined
  const asked = promptOrigin(node, folder, receive, () => closed)
  const draft = drafts(receive)
  // Every message of the turn: Claude takes more in while it works.
  let turn: { prompts: string[]; id?: string } | undefined
  // Claude takes everything at once. What waits for Codex goes in after a step of its work.
  const handed =
    node.agent === 'codex'
      ? handing(node, folder, record, () => !closed && receive({ handed: true }))
      : undefined
  const box = claude
    ? inbox(
        node,
        {
          place,
          rows,
          write: (frame) => !closed && void child.stdin.write(`${JSON.stringify(frame)}\n`),
          bypass: guard.bypass
        },
        !!task,
        (unsure) => !closed && receive({ handed: true, unsure })
      )
    : undefined
  const off = register(token, (f) =>
    f.hook_event_name === 'DirectorWait'
      ? Promise.resolve(turns?.wait?.(f))
      : handleHook(f).finally(guard.check)
  )
  /** Which of these Claude still has in its own queue as a turn ends with these words. */
  const unread = async <T extends { prompt: string }>(taken: T[], answer: string) =>
    read ? stillUnread(() => rows(read!), taken, answer.trim()).catch(() => []) : []
  /** What the last program was given and never read, because it ended, goes in again, first. */
  async function lostWith(f: Hook) {
    const last = node.transcript ?? { session: f.session_id, path: f.transcript_path ?? '' }
    const cursor = node.transcriptCursor
    const from = { ...last, bytes: cursor?.session === last.session ? cursor.bytes : 0 }
    // One begun anew knows none of it.
    const unsure = await settleTyped(node, resume ? rows : () => Promise.resolve([]), from, began)
    if (unsure.length) {
      receive({ unsure })
    }
  }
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
        await subRoom.hook(f)
        await seen.hook(f)
      }
      return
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
      handed?.forget()
      asked.forget()
      // Messages typed after the command are read in the new conversation, with no hook of their own.
      const next = [...(node.unread ?? []).map((u) => u.prompt), ...(box?.open() ?? [])]
      turn = next.length ? { prompts: next } : undefined
      read = node.transcript && { ...node.transcript, bytes: 0 }
      said.start(next, f.session_id)
      box?.hook(f)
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
      return
    }
    follow(f.session_id)
    // Its question comes on the screen at this moment: from here on nothing is typed into it.
    const menu =
      node.agent === 'claude' &&
      (name === 'PermissionRequest' ||
        (name === 'PreToolUse' &&
          !f.agent_id &&
          ['AskUserQuestion', 'ExitPlanMode'].includes(f.tool_name ?? '')))
    if (menu) {
      guard.event('PermissionRequest')
    }
    await subRoom.hook(f)
    if (name === 'SessionStart' && !started && claude) {
      await lostWith(f).catch(() => undefined)
    }
    if (f.transcript_path && !f.agent_id) {
      node.transcript = { session: f.session_id, path: f.transcript_path }
    }
    // What stood in the queue of the program before went with it.
    read ??= await place().catch(() => undefined)
    const another = box?.hook(f)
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
      // Claude says it as soon as it takes the words in: at work the turn it is on goes on.
      const during = !!turn && node.agent === 'claude' && guard.busy()
      if (!during) {
        await handed?.settle(f)
      }
      if (node.reloading) {
        receive({ received: f.prompt ?? '' })
      }
      const taken = f.prompt ? [f.prompt] : []
      if (during) {
        turn!.prompts.push(...taken)
        taken.forEach(said.also)
      } else {
        turn = { prompts: taken, id: f.turn_id }
        said.start(taken, f.session_id)
      }
      await asked.heard(f, guard.entered, another)
      // Ours is still on its way: a prompt without its words was another.
      guard.event(another ? 'InboxPrompt' : name, f.prompt ?? (node.outgoing && ''))
      if (during && !closed) {
        // No state changed that would ask for the next one of several.
        receive({})
      }
      return !closed && !f.agent_id && !during ? turns?.start(f) : undefined
    } else if (name === 'Stop') {
      await handed?.settle(f)
      const over = f.last_assistant_message ?? ''
      const end = await place().catch(() => undefined)
      const [left, open] = await Promise.all([
        unread(node.unread ?? [], over),
        unread(turn?.prompts.map((prompt) => ({ prompt })) ?? [], over)
      ])
      node.unread = left.length ? left : undefined
      // As long as a command is followed, the rows of all that wait before it are needed.
      if (end && !left.length && !open.length && !guard.held()) {
        // One that goes in at this moment stands before the end, and its hook comes later.
        const going = [node.outgoing, ...(node.sent ?? [])].flatMap((s) => s?.in ?? [])
        const same = going.filter((p) => p.session === end.session).map((p) => p.bytes)
        read = { ...end, bytes: Math.min(end.bytes, ...same) }
      }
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
      const submitted = turn.prompts
      const next = trouble ? [] : open.map((o) => o.prompt)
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
      if (next.length) {
        // Claude goes on at once with what was typed while it wrote: nothing has ended.
        record(`${next.length} message still to read: the turn goes on`)
        turn = { prompts: next }
        said.start(next, f.session_id)
        receive({ ended: { answer } })
        return
      }
      receive({ done: true, trouble, ended: { answer } })
    } else if (name === 'PreToolUse' || name.startsWith('PostToolUse')) {
      // A sub agent edits for the row it belongs to. Its steps are no turn of the chat, which may
      // long have ended: they would hold the chat "working", and its messages, until all are done.
      if (f.agent_id) {
        return name === 'PreToolUse' ? undefined : guard.helped()
      }
      // What it wrote before this step appears before it, as it is written.
      for (const part of await said.read(f).catch(() => [])) {
        receive({ say: part.text, beforeTool: part.beforeTool, conversation })
      }
      if (!closed) {
        receive(tool(f))
        if (!menu) {
          guard.event(name)
        }
        if (name.startsWith('PostToolUse')) {
          return [handed?.step(), turns?.step(f)].filter(Boolean).join('\n\n') || undefined
        }
      }
      return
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
    if (reviewed && f.agent_id) {
      return
    }
    if (!menu) {
      guard.event(reviewed ? 'AutoReview' : name)
    }
  }
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (!relayedHook(line, token, child.stdin, closed) && !box?.line(line)) {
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
    box?.stop()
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
    inbox: box,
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
