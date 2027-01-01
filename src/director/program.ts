import { readKeeperTell } from '../shared/agent-map/keeper'
import { finishActivity } from './manager-finish'
import { job } from './job-marks'
import { lifetime, MAKING } from './program-lifetime'
import { register } from './hook-channel'
import { relayedHook } from './hook-relay'
import { countCompactions } from './compactions'
import { screenTail } from './screen-tail'
import { terminalReport, turnTrouble } from './terminal-report'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { StringDecoder } from 'node:string_decoder'
import { closeTerminal, launchProgram } from './runtime'
import { statusContext } from './usage'
import { longPrompt } from './earlier-chat'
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
import { brought } from './writer'
import { drafts } from './growing'
import { hookName, recorder } from './signals'
import { connected } from './connectors-data'
import { programScreen } from './program-screen'
import { programPort } from './program-io'
import { jobRows } from '../main/memory/map-computer'
import { childSession, programObserver } from './program-observe'
import { wholeAnswer } from './answer'
import { commandIn, isTyped, lengthOf, notThere, rowsFrom, stillUnread, type Place } from './unread'
import { uncovers } from './resume'
import { codexReviews } from './codex-review'
import { chatProcess } from '../main/memory/agent-process-registry'
import type { Chat, Stored, View } from './shared'
import type { Event } from './provider'

export function program(
  folder: string,
  node: Chat,
  task: string,
  receive: (e: Event) => void,
  resume?: string,
  settings?: () => View['settings'],
  autoReview?: boolean,
  continueTurn = false,
  startAnyway = false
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
    !!node.nativeCheck,
    continueTurn,
    startAnyway ? '--start-anyway' : node.manualStart ? '--manual' : undefined
  )
  let began = Date.now()
  child.once('spawn', () => {
    began = Date.now()
    guard.launched()
    if (node.first) {
      node.first.at = began
    }
  })
  const tracking = chatProcess(child, node.id)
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
      // At its prompt, and only the still screen said so: no hook announced the end of the turn.
      if (event.screenState === 'ready') {
        node.broken = guard.unsaid() || undefined
        if (node.broken) finishActivity(node, 'Interrupt')
      } else if (event.screenState === 'busy') {
        node.broken = undefined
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
  if (life.unmade()) {
    guard.launched(MAKING)
  }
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
  const said = replies(node, folder)
  const reviewer = node.agent === 'codex' ? codexReviews(node, folder) : undefined
  const asked = promptOrigin(node, folder, receive, () => closed)
  const draft = drafts(receive)
  // Every message of the turn: Claude takes more in while it works.
  let turn: { prompts: string[]; id?: string } | undefined
  const off = register(token, (f) => handleHook(f).finally(guard.check))
  /** Which of these Claude still has in its own queue as a turn ends with these words. */
  const unread = async <T extends { prompt: string }>(taken: T[], answer: string) =>
    read ? stillUnread(() => rows(read!), taken, answer.trim()).catch(() => []) : []
  /** Its conversation, also to the host: that one belongs to this program alone. */
  function follow(session: string) {
    void (session !== conversation && child.stdin.write(`${JSON.stringify({ chat: session })}\n`))
    conversation = session
  }
  async function handleHook(f: Hook): Promise<void> {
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
      }
      return
    }
    if (childSession(node.agent, conversation, f)) {
      if (remember(node, f)) {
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
      asked.forget()
      // Messages typed after the command are read in the new conversation, with no hook of their own.
      const next = (node.unread ?? []).map((u) => u.prompt)
      turn = next.length ? { prompts: next } : undefined
      read = node.transcript && { ...node.transcript, bytes: 0 }
      said.start(next, f.session_id)
      receive({ conversation, context: 0, cleared: true })
      guard.event(name)
      return
    }
    if (conversation && f.session_id !== conversation) {
      if (name === 'SessionStart' && resume && !started) {
        receive({ rejected: true, failure: 'The program opened a different chat.' })
        return
      }
      record('ignored: session mismatch')
      return
    }
    if (!conversation && name !== 'SessionStart') {
      return
    }
    if (!f.agent_id) {
      finishActivity(node, f.hook_event_name, f.prompt)
    }
    if (f.hook_event_name === 'Interrupt') return
    connected(f, receive)
    if (name === 'StatusLine') {
      return statusContext(node.agent, f, receive)
    }
    if (!remember(node, f)) {
      record('ignored: duplicate event')
      return
    }
    follow(f.session_id)
    node.phone = (claude && f.phone === true) || undefined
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
    if (name === 'SessionStart' && !started && claude) {
      // What stood in the queue of the program before ended with it, as in any terminal.
      node.unread = undefined
    }
    if (f.transcript_path && !f.agent_id) {
      node.transcript = { session: f.session_id, path: f.transcript_path }
    }
    read ??= await place().catch(() => undefined)
    const another = name === 'UserPromptSubmit' && (!!f.prompt_other || brought(f.prompt))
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
      return
    } else if (name === 'SubagentStart' || name === 'SubagentStop') {
      return
    } else if (name === 'UserPromptSubmit') {
      // Claude says it as soon as it takes the words in: at work the turn it is on goes on.
      const during = !!turn && node.agent === 'claude' && guard.busy()
      // Codex says only here what went in: a text too long for the hook is read from its file.
      const ours = f.prompt_omitted && guard.sending()
      const long = ours ? await longPrompt(node, folder, f, ours).catch(() => undefined) : undefined
      if (closed) {
        return
      }
      if (node.reloading) {
        void (
          f.prompt_omitted && !long
            ? longPrompt(node, folder, f)
            : Promise.resolve(long ?? f.prompt)
        ).then((words) => !closed && receive({ received: words ?? '' }))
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
      guard.event(another ? 'OthersPrompt' : name, long ?? f.prompt ?? (node.outgoing && ''))
      if (during && !closed) {
        // No state changed that would ask for the next one of several.
        receive({})
      }
      return
    } else if (name === 'Stop') {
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
        const going = [node.outgoing?.in ?? []].flat()
        const same = going.filter((p) => p.session === end.session).map((p) => p.bytes)
        read = { ...end, bytes: Math.min(end.bytes, ...same) }
      }
      if (!turn) {
        // A turn the program began by itself (a finished helper woke it) still ends here.
        record('turn ended without a prompt of ours')
        receive({ ended: { answer: await wholeAnswer(node, folder, f) } })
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
      const answer =
        (await wholeAnswer(node, folder, f)) ?? (f.answer_bytes ? undefined : reply?.at(-1)?.text)
      if (closed) {
        return
      }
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
        if (name !== 'PreToolUse') {
          guard.helped()
        }
        return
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
      }
      return
    } else if (name === 'Notification') {
      if (f.notification_type === 'idle_prompt') {
        // The screen guard decides: mid turn it believes this only once the busy line is gone.
        if (started) {
          guard.event('idle_prompt')
        }
        return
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
  let waiting = false
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (closed) return
    const keeper = readKeeperTell(line)
    if (keeper) {
      if (keeper.state === 'waiting') {
        waiting = true
        guard.waiting()
      } else if (waiting) {
        waiting = false
        guard.launched()
        if (node.first) node.first.at = Date.now()
      }
      receive({ keeper })
      return
    }
    if (!relayedHook(line, token, child.stdin, closed)) {
      seen.lineReceived(line, child.pid ?? 0, report, record)
    }
  })
  function stop() {
    if (closed) {
      return
    }
    closed = true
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
      const failure = report.ended(tail.text(), child.exitCode)
      const rejected = !!resume && !started && report.noChat(tail.text())
      receive({
        failure,
        rejected,
        gone: report.gone(),
        expectedEnd: started && report.cleanExit()
      })
    }
  }
  child.on('error', ended).on('close', ended)
  child.stdin.on('error', () => record('terminal input closed'))
  return {
    screen,
    token,
    stop,
    ask(text: string, files: Stored[] = []) {
      const input = terminalContent(text, files, folder, node.agent === 'claude')
      guard.ask(input.text, input.images)
    },
    canWake: guard.canWake,
    retry: guard.retry,
    readLimits: async () => false,
    identify: tracking.identify,
    ...life
  }
}
