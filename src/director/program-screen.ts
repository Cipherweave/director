/* eslint-disable max-lines -- Why: one state machine decides when a terminal may be typed into; split up, its flags would be shared by files that must change together. */
import { claudeSubmission } from './program-submit'
import { codexSubmission } from './codex-submit'
import { usageScreen, observeBanner } from './usage-screen'
import { busyWatch, startQuestion, terminalReply, typedLine } from './terminal-dialog'
import { rest, restingAt, running, screenReads } from './idle-prompt'
import { newSize, screenReport } from './screen-report'
import type { Command, Program } from './shared'
import type { Event } from './provider'

export function programScreen(
  initial: string,
  receive: (e: Event) => void,
  write: (data: object) => void,
  unread: () => boolean,
  record: (reason: string) => void,
  agent: Program = 'claude',
  unwatched = false
) {
  const parser = usageScreen()
  parser.resize(80, 24)
  let idle = '',
    working = false,
    question = false,
    manual = false,
    begun = false,
    slash = false,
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
  const submit = agent === 'claude' ? claudeSubmission : codexSubmission
  const outbound: ReturnType<typeof claudeSubmission> | ReturnType<typeof codexSubmission> = submit(
    parser,
    write,
    () => !closed && !!idle && !working && !manual && !question && !pending(),
    (next, reason) => {
      report(next, reason)
      // A still screen says nothing new: the wait for rest starts again, or it would never end.
      if (next === 'unsent') {
        still.watch(true)
      }
    },
    record,
    () => {
      // Local commands can open a menu without firing UserPromptSubmit.
      if (slash) {
        slash = false
        outbound.clear()
        manual = true
        local = true
        report('idle', 'terminal command')
      }
    }
  )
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
  const { typed, veto, tip } = screenReads(parser, agent)
  let tipped = 0
  /**
   * An offer holds up every message to a terminal nobody looks at. Escape turns it down and
   * changes no setting. In the person's own chat it stays: they may be reading it.
   */
  function closeTip() {
    if (!unwatched || question || manual || !tip()) {
      return false
    }
    if (Date.now() - tipped > 60000) {
      tipped = Date.now()
      record('closed an offer of the program')
      write({ data: String.fromCharCode(27) })
      setTimeout(check, 3000).unref()
    }
    // Still there after that: it is said like any other question.
    return Date.now() - tipped < 2500
  }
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
    const found = restingAt({
      box: typed(),
      runs: running(parser.text()),
      asks: !!veto(),
      question,
      working,
      // A turn a hook announced ends by a hook, unless its busy line came and went.
      ends: drawn || lit,
      failed: outbound.failed(),
      due: !pause,
      manual,
      fresh: agent === 'codex' && !begun && !idle
    })
    if (!found) {
      return
    }
    record(`at rest: ${found}`)
    if (found === 'answered') {
      question = false
      event(running(parser.text()) ? 'screen' : 'idle_screen')
    } else if (found === 'turn over') {
      event('idle_screen')
    } else if (found === 'press enter again') {
      again = true
      tries++
      // The still screen with no work and no question on it is the idle prompt, signal or not.
      idle ||= 'idle_screen'
      try {
        outbound.retry()
        record(`pressed enter again (${tries})`)
      } catch {
        record('retry refused')
      }
      later()
    } else {
      if (found === 'typed text gone' && lit) {
        lit = false
        outbound.clear()
        receive({ local: true })
      } else if (found === 'typed text gone') {
        // After our Enter it may have gone in, and is only said: typed again it could arrive twice.
        const twice = again || !!outbound.failed()?.sent
        outbound.clear()
        fresh()
        receive({ lost: twice ? 'again' : 'once' })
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
  function check() {
    if (closed || pending()) {
      return
    }
    if (outbound.active()) {
      // Its busy line after our Enter: the message went in, whether or not a hook says so.
      lit ||= turn.shown()
      if (closeTip()) {
        return
      }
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
      return
    }
    // Mid turn the screen holds the agent's own words: only the program's own request counts.
    const dialog = working ? '' : veto()
    if (dialog && closeTip()) {
      return
    }
    if (question || dialog) {
      drop()
      clearTimeout(stale)
      report(
        'waiting',
        dialog ? `screen check failed: ${dialog}` : 'permission or question hook',
        startQuestion(dialog)
      )
      return
    }
    lit ||= working && turn.shown()
    if (turn.began(working)) {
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
    const reason = pending() ? 'terminal output pending' : veto()
    const unsafe = !idle || working || manual || question || closed
    if (outbound.active() || state() !== 'ready' || unsafe || reason) {
      record(`write refused: ${reason || state()}`)
      throw new Error('Check the prompt in Terminal before sending.')
    }
    return typedLine(agent === 'claude' ? text : text.trim(), images.length > 0)
  }
  function ask(text: string, command = false, images: string[] = []) {
    const line = checkedLine(text, images)
    clearTimeout(stale)
    fresh()
    slash = command || line.startsWith('/')
    outbound.start(line, images)
  }
  function event(name: string, prompt?: string) {
    if (closed) {
      return
    }
    if (
      question &&
      // A question before the start (trust this folder?) is answered once the session starts.
      !['PostToolUse', 'PostToolUseFailure', 'Stop', 'UserPromptSubmit', 'SessionStart'].includes(
        name
      )
    ) {
      record('ignored: question pending')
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
    if (name === 'UserPromptSubmit' || slash) {
      slash = false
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
    } else if (outbound.active()) {
      outbound.fail('hook during submit')
    }
    clearTimeout(settle)
    begun ||= name === 'SessionStart'
    settling = false
    if (!question) {
      before = working ? '' : idle
    }
    question = false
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
      if (!task && state() !== 'timeout') {
        report('idle', `${name} received`)
      }
      // Start the guard interval once per hook. Repaints and resize events never restart it.
      settle = setTimeout(() => {
        settling = false
        check()
      }, 2000)
    } else if (name === 'PermissionRequest' || name === 'Notification') {
      question = true
      working = false
      report('waiting', 'permission or question hook')
    } else {
      working = true
      report('busy', 'turn in progress')
    }
  }
  const opening = setTimeout(() => {
    if (!screenSeen && !working && !question && !manual) {
      report('timeout', 'no visible output after 90 seconds')
    }
  }, 90000)
  record('ready=false: no SessionStart seen')
  watchdog()
  return {
    ask: (text: string, images?: string[]) => ask(text, false, images),
    check,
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
    send(c: Command) {
      if (closed) {
        return
      }
      const size = newSize(c)
      if (size) {
        if (agent === 'codex' && outbound.active() && `${parser.size()}` !== `${size}`) {
          outbound.fail('terminal resized')
        }
        parser.resize(...size)
        write({ cols: size[0], rows: size[1] })
        check()
      }
      if (c.action === 'slash' && c.text) {
        ask(c.text, true)
      }
      if (c.action === 'input' && c.text) {
        if (!terminalReply(c.text)) {
          if (slash) {
            slash = false
            outbound.clear()
          } else {
            // The person's own keys: what stands in the box is theirs to send or clear now.
            outbound.fail('manual terminal input', true, true)
          }
          // The answer to a question before the start is not a message of its own: the task still waits.
          if (begun || state() !== 'waiting') {
            task = ''
          }
          manual = c.text !== String.fromCharCode(27)
          still.watch(true)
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
    /** One row less and back: the program draws its whole screen again. */
    redraw() {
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
    },
    close() {
      clearTimeout(opening)
      still.stop()
      closed = true
      fresh()
      outbound.clear()
      clearTimeout(settle)
      clearTimeout(stale)
      parser.dispose()
    }
  }
}
