import { critical } from './signals'
/* eslint-disable max-lines -- Why: one state machine decides when a terminal may be typed into; split up, its flags would be shared by files that must change together. */
import { bare } from './claude-box'
import { claudeSubmission } from './program-submit'
import { codexSubmission } from './codex-submit'
import { usageScreen, observeBanner } from './usage-screen'
import { busyWatch, startQuestion, terminalReply, typable, typedLine } from './terminal-dialog'
import { rest, restingAt, running, screenReads } from './idle-prompt'
import { newSize, screenReport } from './screen-report'
import type { CommandRow } from './unread'
import type { Command, Program } from './shared'
import type { Event } from './provider'

/** So long the box is gone before that is a menu: one that can be read, or any other. */
const MENU = 400
const GONE = 5000
/** After that a command that left no trace is asked about, and so long Claude is given to answer. */
const SILENT = 20000
const CALM = 3000
/** So long after the first doubt a message may still be confirmed before it counts as failed. */
const UNPROVEN = 30000

export function programScreen(
  initial: string,
  receive: (e: Event) => void,
  write: (data: object) => void,
  unread: () => boolean,
  record: (reason: string) => void,
  agent: Program = 'claude',
  /** Its saved chat: how long it is before something is typed, and what it says of a command. */
  chat?: {
    place?: (ours?: boolean) => Promise<void>
    command: () => Promise<CommandRow>
    /** The words typed last, once they stand in Claude's own queue. */
    taken?: () => Promise<string | undefined>
  }
) {
  const parser = usageScreen()
  parser.resize(80, 24)
  let idle = '',
    working = false,
    question = false,
    manual = false,
    begun = false,
    slash = '',
    local = false,
    closed = false,
    screenSeen = false,
    promptSeen = false
  // How the open turn is known: a hook, or only the screen. Whether its busy line was ever seen.
  let drawn = false,
    lit = false,
    again = false
  const banner = observeBanner(agent, receive)
  // What it rested on when the question came up: a sub agent may ask while the chat rests.
  let before = ''
  let oldChatOpen = false
  /** The app has chosen the whole chat; `over`: that changed nothing, so the person is asked. */
  let whole: { timer: ReturnType<typeof setTimeout>; over?: boolean } | undefined
  let revision = 0,
    parsed = 0,
    task = initial
  const { report, state } = screenReport(receive, record, () => closed)
  let settling = false
  let settle: ReturnType<typeof setTimeout> | undefined
  // A message that did not go in is tried again until it does, never given up on.
  let tries = 0
  let pause: ReturnType<typeof setTimeout> | undefined
  const PAUSES = [5000, 15000, 30000, 60000, 120000, 300000]
  function fresh() {
    tries = 0
    clearTimeout(pause)
    pause = undefined
  }
  function later() {
    clearTimeout(pause)
    pause = setTimeout(
      () => {
        pause = undefined
        still.watch(true)
      },
      PAUSES[Math.min(tries, PAUSES.length) - 1] ?? PAUSES[0]
    )
    pause.unref?.()
  }
  let stale: ReturnType<typeof setTimeout> | undefined
  let refused: ReturnType<typeof setTimeout> | undefined
  const claude = agent === 'claude'
  // Something stands over Claude's input box: a message waits until the box is back.
  let covered: false | 'box' | 'words' = false
  /**
   * A command of Claude itself, sent from Chat (`ours`) or typed in Terminal, from its Enter until it
   * has run for certain: what is typed before that could answer the menu it opens. `calm`: no other
   * turn was at work then or since. `asked`: the last resort was begun, and `drew`: it drew since.
   */
  let command:
    | {
        line: string
        ours: boolean
        at: number
        from: number
        calm: boolean
        menu?: number
        asked?: number
        drew?: number
      }
    | undefined
  let following: ReturnType<typeof setTimeout> | undefined
  /** Typed in Terminal since the last Enter there, and what was drawn before the last key. */
  let keys = ''
  let keyed: number | undefined
  /** A message without its hook so far. It counts as failed only if nothing confirms it in time. */
  let unproven: ReturnType<typeof setTimeout> | undefined
  function noTurn() {
    clearTimeout(unproven)
    unproven = undefined
    critical('message failed', 'program-screen', undefined, false, { agent, reason: 'no turn' })
  }
  function proven() {
    if (!outbound.active()) {
      clearTimeout(unproven)
      unproven = undefined
    }
  }
  /** It is given back or gone, and no hook said that it went in. */
  function lost(how: 'once' | 'again') {
    if (unproven) {
      noTurn()
    }
    receive({ lost: how })
  }
  function told(next: 'sending' | 'unsent', reason: string, touched?: boolean) {
    // Typing changes nothing about a turn at work or an open question.
    if (question || (next === 'sending' && working)) {
      record(reason)
    } else {
      report(next, reason)
    }
    // A still screen says nothing new: the wait for rest starts again, or it would never end.
    if (next === 'unsent') {
      if (!closed && !touched) {
        const category = {
          'no UserPromptSubmit in 3 minutes': 'no turn',
          'no UserPromptSubmit in 10 seconds': 'no turn',
          'paste echo not seen in 60 seconds': 'echo',
          'terminal resized': 'size',
          'no longer free after the new size': 'size'
        } as const
        const fixed = Object.hasOwn(category, reason)
          ? category[reason as keyof typeof category]
          : 'box'
        if (fixed === 'no turn') {
          // A slow program takes it a moment later: Enter is tried again all the same.
          unproven ??= setTimeout(noTurn, UNPROVEN)
        } else {
          critical('message failed', 'program-screen', undefined, false, { agent, reason: fixed })
        }
      }
      still.watch(true)
    }
  }
  const outbound: ReturnType<typeof claudeSubmission> | ReturnType<typeof codexSubmission> = claude
    ? claudeSubmission(
        parser,
        write,
        // Never Enter while a question is open: it could become the answer.
        () => !closed && !question && !pending(),
        told,
        record,
        () => {
          // A command of Claude itself may run without a word of a hook.
          if (slash) {
            hold(slash, true)
            slash = ''
          } else {
            following = setTimeout(() => void queued(), 600)
          }
        },
        boxFree,
        (over) => {
          record(over ? 'input box covered: the message waits' : 'not typed: the message waits')
          covered = over
          receive({ lost: 'once', ...(over ? { covered: true } : {}) })
          // Some keys change nothing on the screen: asked to draw, Claude says that it is through.
          if (over && keyed === revision) {
            redraw()
          }
          check()
        },
        chat?.place,
        () => !!keys
      )
    : codexSubmission(
        parser,
        write,
        () => !closed && !!idle && !working && !manual && !question && !pending(),
        told,
        record,
        () => {
          // Local commands can open a menu without firing UserPromptSubmit.
          if (slash) {
            slash = ''
            outbound.clear()
            manual = true
            local = true
            report('idle', 'terminal command')
          }
        }
      )
  /** A message can be typed: Claude takes it at work too, but only its own box will do then. */
  function boxFree() {
    // What the person just began may not be drawn yet: typed now, ours would stand behind it.
    const free = !closed && !question && !command && !pending() && keyed !== revision
    return free && !outbound.dialog() && typed() !== undefined
  }
  /** Some of what the app sends may stand in the box. */
  const entered = () => 'typed' in outbound && outbound.typed()
  const entries = () => outbound.dialog() || /^\s*❯ \d+\. /m.test(parser.text())
  function hold(line: string, ours: boolean) {
    const now = Date.now()
    const calm = !working && !turn.shown()
    command = { line, ours: ours || !!command?.ours, at: now, from: now, calm }
    follow()
  }
  /** Enter in Terminal: held like a command from Chat, unless it certainly sent plain words. */
  function pressed(text: string) {
    keys += text === '\x1b\r' ? '\n' : text
    if (!text.includes('\r')) {
      return
    }
    // A line end in a paste or behind a backslash sends nothing.
    const all = keys.replace(
      // eslint-disable-next-line no-control-regex -- Why: the marks of a paste are these.
      /\x1b\[200~([\s\S]*?)(?:\x1b\[201~|$)|\\\r/g,
      (_, paste = '') => typable(paste)
    )
    const end = all.lastIndexOf('\r')
    if (end === -1) {
      return
    }
    keys = all.slice(end + 1)
    const words = all.slice(0, end)
    // An arrow or a tab may bring back or complete a command: then only the box says what it was.
    const plain = words === typable(words)
    const isCommand = (line: string) => /^\s*\//.test(line)
    const box = typed()
    if (question || !begun || (plain && box !== undefined && ![words, box].some(isCommand))) {
      return
    }
    hold(plain && isCommand(words) ? words : (box ?? ''), false)
    void chat?.place?.(false)
  }
  function forgetCommand() {
    clearTimeout(following)
    command = undefined
  }
  /** It ran: the way is free, or its menu is open and holds the box itself. */
  function ran(menu: boolean) {
    const sent = command?.ours && entered()
    forgetCommand()
    if (sent) {
      outbound.clear()
      manual = menu && !working
      receive({ local: true })
    }
    still.watch(true)
    check()
  }
  /**
   * Whether the command ran: its row stands in the saved chat, or its menu stands in place of the box.
   * That Claude draws says nothing, on a busy computer the menu comes seconds later. One that Claude
   * keeps until its turn is over has not run; only /compact opens no menu then either. At rest it runs
   * once a turn is seen at work.
   */
  async function look(c: NonNullable<typeof command>) {
    const row = await chat?.command().catch(() => undefined)
    if (closed || command !== c) {
      return
    }
    const now = Date.now()
    const calm = !question && !pending()
    const box = typed() !== undefined
    c.menu = row !== 'waits' && calm && promptSeen && !box ? (c.menu ?? now) : undefined
    if (
      row === 'ran' ||
      (c.calm && turn.shown()) ||
      (c.menu && now - c.menu >= (entries() ? MENU : GONE))
    ) {
      return ran(!!c.menu)
    }
    if (row === 'waits') {
      Object.assign(c, { from: now, calm: false, asked: undefined, drew: undefined })
    } else if (!c.asked && now - c.from >= SILENT) {
      // Some leave neither a row nor a menu. Claude answers in order: once it has drawn anew, long
      // after the command, and still shows no menu, there is none.
      c.asked = revision
      redraw()
    } else if (c.asked && revision !== c.asked) {
      c.drew ??= now
      const left = !c.ours || !outbound.active() || ('gone' in outbound && outbound.gone())
      if (now - c.drew >= CALM && calm && box && left) {
        record('command left neither a row nor a menu')
        return ran(false)
      }
    }
    follow()
  }
  /** While it compacts Claude takes words in without a hook: its saved chat shows them as waiting. */
  async function queued() {
    const mine = following
    const prompt = await chat?.taken?.().catch(() => undefined)
    if (closed || following !== mine || !outbound.active()) {
      return
    }
    // While it compacts its rows come without the words: then those must have left the box.
    if (prompt && 'gone' in outbound && outbound.gone()) {
      event('UserPromptSubmit', prompt)
      receive({ user: prompt, early: true })
    } else {
      following = setTimeout(() => void queued(), 600)
    }
  }
  function follow() {
    clearTimeout(following)
    const c = command
    if (c) {
      following = setTimeout(() => void look(c), Date.now() - c.at < 5000 ? 250 : 1000)
    }
  }
  /** At work the screen never rests: what became of a message not confirmed is decided here. */
  function unconfirmed() {
    const f = outbound.failed()
    if (!claude || !working || !f || !('gone' in f)) {
      return
    }
    if (f.ours) {
      if (!pause) {
        enterAgain()
      }
    } else if (f.gone && !command) {
      // Enter was pressed on it and it left the box, but no hook said so: nobody knows.
      outbound.clear()
      lost(f.sent ? 'again' : 'once')
    }
  }
  function enterAgain() {
    tries++
    try {
      outbound.retry()
      record(`pressed enter again (${tries})`)
    } catch {
      record('retry refused')
    }
    later()
  }
  function missing() {
    outbound.fail('signal lost')
    clearTimeout(stale)
    clearTimeout(settle)
    drop()
    idle = ''
    working = false
    settling = false
    if (!question && state() !== 'waiting' && state() !== 'timeout') {
      report('missing', 'no recent signal')
    }
  }
  /** A question before the session has started (trust this folder?) must not cost it its task. */
  function drop() {
    if (begun) {
      task = ''
    }
  }
  const turn = busyWatch(() => parser.text())
  function watchdog() {
    clearTimeout(stale)
    // A startup hook may arrive before the program draws its input box.
    stale = setTimeout(() => {
      if (working || (!promptSeen && typed() === undefined)) {
        watchdog()
      } else {
        missing()
      }
    }, 30000)
  }
  const { typed, veto, oldChat, bypass } = screenReads(parser, agent)
  const pending = () => parsed !== revision || unread()
  const still = rest(() => parser.text(), rested)
  /**
   * The screen has been still for three seconds. With an empty input box and no sign of work the
   * program is at its idle prompt, so nothing here may go on saying or waiting for anything else.
   */
  function rested() {
    if (closed || !screenSeen) {
      return
    }
    if (pending()) {
      still.watch(true)
      return
    }
    // What becomes of a command is followed by itself.
    const failed = command ? undefined : outbound.failed()
    const found = restingAt({
      // Nothing of ours is left: what stands there are the person's own words.
      box: failed && 'gone' in failed && failed.gone ? '' : typed(),
      runs: running(parser.text()),
      asks: !!veto(),
      question: question || oldChatOpen,
      working,
      // A turn a hook announced ends by a hook, unless its busy line came and went.
      ends: drawn || lit,
      failed,
      began: 'began' in outbound && outbound.began(),
      due: !pause,
      manual,
      fresh: agent === 'codex' && !begun && !idle
    })
    if (!found) {
      return
    }
    record(`at rest: ${found}`)
    if (found === 'answered') {
      question = oldChatOpen = false
      event(running(parser.text()) ? 'screen' : 'idle_screen')
    } else if (found === 'turn over') {
      event('idle_screen')
    } else if (found === 'press enter again') {
      again = true
      // The still screen with no work and no question on it is the idle prompt, signal or not.
      idle ||= 'idle_screen'
      enterAgain()
    } else {
      if (found === 'went in' || (found === 'typed text gone' && lit)) {
        lit = false
        outbound.clear()
        proven()
        receive({ local: true })
      } else if (found === 'typed text gone') {
        // After our Enter it may have gone in, and is only said: typed again it could arrive twice.
        const twice = again || !!outbound.failed()?.sent
        outbound.clear()
        fresh()
        lost(twice ? 'again' : 'once')
        again = true
      } else if (local) {
        receive({ local: true })
      }
      manual = local = false
      begun = true
      idle ||= 'idle_screen'
      check()
    }
  }
  /**
   * Nobody should have to touch a terminal for this one question. runtime.ts tells
   * Claude not to ask; a Claude that asks all the same gets the second choice, the whole chat, once.
   */
  function chooseWhole() {
    whole ??= {
      timer: setTimeout(() => {
        if (oldChat() !== undefined) {
          record('old chat question: chose the whole chat')
          write({ data: '2' })
        }
        whole!.timer = setTimeout(() => {
          whole!.over = true
          check()
        }, 5000)
      }, 1000)
    }
  }
  function check() {
    if (closed || pending()) {
      return
    }
    // Claude’s complete resume menu can replace a busy screen before any hook arrives.
    oldChatOpen ||= oldChat() !== undefined
    if (oldChatOpen) {
      working = false
      clearTimeout(stale)
      chooseWhole()
      if (whole?.over) {
        report('waiting', 'old chat question on screen', startQuestion('old chat'))
      }
      return
    }
    if (
      covered &&
      boxFree() &&
      (covered === 'box' || !typed() || ('stashed' in outbound && !outbound.stashed()))
    ) {
      covered = false
      receive({ covered: false })
    }
    // Not typed yet: nothing of ours stands in the box, so the screen speaks for itself.
    if (outbound.active() && (!claude || entered())) {
      // Its busy line after our Enter: the message went in, whether or not a hook says so.
      lit ||= turn.shown()
      if (outbound.dialog()) {
        const reason = `dialog while submitting: ${veto()}`
        record(reason)
        outbound.fail(reason)
        if (agent === 'codex') {
          report('waiting', reason)
        }
      } else {
        outbound.inspect()
      }
      unconfirmed()
      if (!claude || !outbound.dialog()) {
        return
      }
    }
    // Mid turn the screen holds the agent's own words: only the program's own request counts.
    const dialog = working ? '' : veto()
    if (question || dialog) {
      // After the person's answer about an old chat, the message that opened it still goes in.
      // Also while only a part of it is drawn.
      if (question || (dialog !== 'old chat' && !oldChat())) {
        drop()
      }
      clearTimeout(stale)
      report(
        'waiting',
        dialog ? `screen check failed: ${dialog}` : 'permission or question hook',
        startQuestion(dialog)
      )
      return
    }
    const visible = turn.shown()
    lit ||= working && visible
    if (turn.began(working, visible)) {
      record('turn in progress on screen, not announced')
      event('screen')
      drawn = true
    }
    if (working) {
      report('busy', 'turn in progress')
      return
    }
    if (!idle) {
      if (state() === 'waiting') {
        report('opening', 'waiting for session signal')
        watchdog()
      }
      return
    }
    if (manual) {
      report('idle', 'manual terminal input')
      return
    }
    if (!screenSeen && state() === 'timeout') {
      return
    }
    if (!screenSeen || settling) {
      report('idle', !screenSeen ? 'awaiting first screen' : 'settling after idle hook')
      return
    }
    clearTimeout(stale)
    promptSeen ||= typed() !== undefined
    report('ready', `${idle}, no dialog`)
    if (task) {
      const first = task
      task = ''
      try {
        ask(first)
      } catch {
        report('blocked', 'check Terminal before sending')
      }
    }
  }
  function checkedLine(text: string, images: string[]) {
    if (claude) {
      if (outbound.active() || !begun || question || state() === 'waiting' || covered || closed) {
        record(`write refused: ${state()}`)
        throw new Error('Check the prompt in Terminal before sending.')
      }
      return typedLine(text, images.length > 0)
    }
    const reason = pending() ? 'terminal output pending' : veto()
    const unsafe = !idle || working || manual || question || closed
    if (outbound.active() || state() !== 'ready' || unsafe || reason) {
      record(`write refused: ${reason || state()}`)
      throw new Error('Check the prompt in Terminal before sending.')
    }
    return typedLine(text.trim(), images.length > 0)
  }
  function ask(text: string, command = false, images: string[] = []) {
    const line = checkedLine(text, images)
    clearTimeout(stale)
    fresh()
    slash = command || line.startsWith('/') ? line : ''
    outbound.start(line, images)
  }
  function event(name: string, prompt?: string) {
    if (closed) {
      return
    }
    if (name === 'OthersPrompt') {
      // Another agent's words, not ours: they answer no question and confirm nothing typed here.
      if (question || working) {
        return
      }
    } else if (
      question &&
      // A question before the start (trust this folder?) is answered once the session starts.
      !['PostToolUse', 'PostToolUseFailure', 'Stop', 'UserPromptSubmit', 'SessionStart'].includes(
        name
      )
    ) {
      record('ignored: question pending')
      return
    }
    const asks = name === 'PermissionRequest' || name === 'Notification'
    if (question && name === 'UserPromptSubmit' && 'receipt' in outbound && outbound.active()) {
      // It stood in the box as the question opened: it went in, and the question is still open.
      outbound.receipt(prompt)
      proven()
      return
    }
    if (name === 'SessionStart' && agent === 'codex' && outbound.active()) {
      // Codex opens its session with the first prompt: that prompt is going in, not lost.
      record('session opened by the prompt')
      begun = true
      return
    }
    // An idle report during an open turn counts only once the busy line is gone (interrupted).
    const turning = working && turn.shown()
    if (name === 'idle_prompt' && (manual || outbound.active() || turning)) {
      record('ignored: terminal in use')
      return
    }
    if (name === 'UserPromptSubmit' || (slash && !claude)) {
      slash = ''
      if (name === 'UserPromptSubmit' && 'confirm' in outbound) {
        if (!outbound.confirm(prompt)) {
          working = true
          return
        }
      } else if ('receipt' in outbound) {
        outbound.receipt(prompt)
      } else {
        outbound.clear()
      }
      proven()
      // A turn that something else began says nothing of a command.
      const line = bare(command?.line ?? '')
      if (prompt === undefined || (line && bare(prompt).includes(line))) {
        forgetCommand()
      }
    } else if (claude && name === 'SessionStart' && command) {
      ran(false)
    } else if (outbound.active() && (!claude || name === 'SessionStart')) {
      if ('turned' in outbound && ['PreToolUse', 'PostToolUse', 'Stop'].includes(name)) {
        outbound.turned()
      }
      outbound.fail('hook during submit')
    }
    if (command && name !== 'screen') {
      command.calm = false
    }
    clearTimeout(settle)
    begun ||= name === 'SessionStart'
    settling = false
    if (!question) {
      before = working ? '' : idle
    }
    question = asks
    if (asks && claude) {
      outbound.fail('question during submit', false)
    }
    manual = false
    local = false
    drawn = false
    idle = ''
    watchdog()
    still.watch(true)
    if (name === 'UserPromptSubmit') {
      again = false
      lit = false
      fresh()
    }
    if (['SessionStart', 'Stop', 'idle_prompt', 'idle_screen'].includes(name)) {
      lit = false
      idle = name
      working = false
      turn.idle()
      settling = true
      if (!task && !oldChatOpen && state() !== 'timeout') {
        report('idle', `${name} received`)
      }
      // Start the guard interval once per hook. Repaints and resize events never restart it.
      settle = setTimeout(() => {
        settling = false
        check()
      }, 2000)
    } else if (asks) {
      working = false
      report('waiting', 'permission or question hook')
    } else {
      working = true
      report('busy', 'turn in progress')
    }
  }
  /** One row less and back: the program draws its whole screen again. */
  function redraw() {
    const [cols, rows] = parser.size()
    if (!closed && rows > 2) {
      write({ cols, rows: rows - 1 })
      setTimeout(() => {
        const [c, r] = parser.size()
        if (!closed) {
          write({ cols: c, rows: r })
        }
      }, 60)
    }
  }
  const opens = (ms = 90000) =>
    setTimeout(() => {
      if (!screenSeen && !working && !question && !manual) {
        report('timeout', 'no visible output after 90 seconds')
      }
    }, ms)
  let opening = opens()
  record('ready=false: no SessionStart seen')
  watchdog()
  return {
    /** The last turn is over by the look of the screen alone: Escape, or it broke off. */
    unsaid: () => idle === 'idle_screen' && begun,
    /** Refused though it rests, because it is drawing for one: said to be ready again, or its words
     *  would wait for a change on a screen that stands still. */
    ask(text: string, images?: string[]) {
      try {
        ask(text, false, images)
      } catch (error) {
        clearTimeout(refused)
        refused = setTimeout(() => {
          if (!closed && state() === 'ready') {
            receive({ screenState: 'ready' })
          }
        }, 1000)
        throw error
      }
    },
    check,
    /** The program is made only now: it has its time from here. With `ms`: it is not made yet. */
    waiting: () => clearTimeout(opening),
    launched(ms?: number) {
      if (!closed) {
        clearTimeout(opening)
        opening = opens(ms)
      }
    },
    /** A turn is open: at work, or it asks something. */
    busy: () => working || question,
    canWake: () =>
      !!idle &&
      !working &&
      !running(parser.text()) &&
      !manual &&
      !outbound.active() &&
      boxFree() &&
      typed() === '' &&
      !veto(),
    entered,
    /** Codex only: how to know the words that are on their way; nothing when none are. */
    sending: () => ('ours' in outbound && outbound.active() ? outbound.ours : undefined),
    held: () => !!command,
    retry: outbound.retry,
    missing,
    event,
    /**
     * A step of a sub agent: its question, if one was open, is answered once the input box is back,
     * whatever words it was asked in. The chat rests on as before, unless it works by now.
     */
    helped() {
      if (!closed && question && !pending() && !veto() && typed() !== undefined) {
        const works = turn.shown() || running(parser.text())
        const back = before && !works ? 'idle_screen' : 'PostToolUse'
        record('question of a sub agent answered')
        question = false
        event(back)
      }
    },
    feed(data: Buffer) {
      const current = ++revision
      parser.feed(data, () => {
        if (!closed && current === revision) {
          parsed = current
          if (!working && !manual) {
            banner(parser)
          }
          if (!screenSeen && parser.text().trim()) {
            screenSeen = true
            clearTimeout(opening)
            record('visible terminal output')
            if ((!idle && !state()) || state() === 'timeout') {
              report('opening', 'waiting for session signal')
            }
          }
          check()
          still.watch()
        }
      })
    },
    /** `sized` is called once the program has its new size: it may have to wait for a message. */
    send(c: Command, sized?: () => void) {
      if (closed) {
        return
      }
      const size = newSize(c)
      if (size) {
        const take = () => {
          if (!closed) {
            parser.resize(...size)
            write({ cols: size[0], rows: size[1] })
            sized?.()
          }
        }
        if ('resized' in outbound) {
          outbound.resized(take)
        } else {
          take()
        }
        check()
      }
      if (c.action === 'slash' && c.text) {
        ask(c.text, true)
      }
      if (c.action === 'input' && c.text) {
        if (!terminalReply(c.text)) {
          if (slash && !claude) {
            slash = ''
            outbound.clear()
          } else if (!question || typed()) {
            // The person's own keys: what stands in the box is theirs to send or clear now.
            outbound.fail('manual terminal input', true, true)
          }
          // The answer to a question before the start is not a message of its own: the task still waits.
          // Neither is the answer to the question about an old chat.
          if ((begun || state() !== 'waiting') && !oldChatOpen && !oldChat()) {
            task = ''
          }
          manual = c.text !== String.fromCharCode(27)
          if (!manual) receive({ interrupted: true })
          still.watch(true)
          if (claude) {
            if (!oldChatOpen) pressed(c.text)
            keyed = revision
          }
          record(manual ? 'input from Terminal' : 'escape from Terminal')
          if (manual && state() === 'ready') {
            report('idle', 'manual terminal input')
          }
        } else {
          record('terminal protocol reply')
        }
        write({ data: c.text })
      }
    },
    redraw,
    bypass,
    close() {
      clearTimeout(opening)
      clearTimeout(refused)
      still.stop()
      closed = true
      fresh()
      clearTimeout(unproven)
      outbound.clear()
      clearTimeout(settle)
      clearTimeout(stale)
      clearTimeout(whole?.timer)
      forgetCommand()
      parser.dispose()
    }
  }
}
