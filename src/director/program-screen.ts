import { claudeSubmission } from './program-submit'
import { codexSubmission } from './codex-submit'
import { usageScreen } from './usage-screen'
import { terminalDialog, terminalReply } from './terminal-dialog'
import type { Command, Program } from './shared'
import type { Event } from './provider'

export function programScreen(
  initial: string,
  receive: (e: Event) => void,
  write: (data: object) => void,
  unread: () => boolean,
  record: (reason: string) => void,
  agent: Program = 'claude'
) {
  const parser = usageScreen()
  parser.resize(80, 24)
  let idle = '',
    working = false,
    question = false,
    manual = false,
    closed = false,
    screenSeen = false
  let revision = 0,
    parsed = 0,
    task = initial
  let state: Event['screenState']
  let settling = false
  let settle: ReturnType<typeof setTimeout> | undefined
  let stale: ReturnType<typeof setTimeout> | undefined
  let lastReason = ''
  function report(next: NonNullable<Event['screenState']>, reason: string) {
    if (closed) {
      return
    }
    const decision = `ready=${next === 'ready'}: ${reason}`
    if (lastReason !== decision) {
      record(decision)
      lastReason = decision
    }
    if (state !== next) {
      state = next
      receive({ screenState: next })
    }
  }
  const submit = agent === 'claude' ? claudeSubmission : codexSubmission
  const outbound = submit(
    parser,
    write,
    () => !closed && !!idle && !working && !manual && !question && !pending(),
    report,
    record
  )
  function missing() {
    outbound.fail('signal lost')
    clearTimeout(stale)
    clearTimeout(settle)
    task = ''
    idle = ''
    working = false
    settling = false
    if (!question && state !== 'waiting' && state !== 'timeout') {
      report('missing', 'no recent signal')
    }
  }
  function watchdog() {
    clearTimeout(stale)
    stale = setTimeout(missing, 30000)
  }
  function pending() {
    return parsed !== revision || unread()
  }
  function veto() {
    return terminalDialog(parser.text())
  }
  function check() {
    if (closed || pending()) {
      return
    }
    if (outbound.active()) {
      if (outbound.dialog()) {
        outbound.fail('dialog while submitting')
        if (agent === 'codex') {
          report('waiting', 'dialog while submitting')
        }
      } else {
        outbound.inspect()
      }
      return
    }
    const dialog = veto()
    if (question || dialog) {
      task = ''
      clearTimeout(stale)
      report('waiting', question ? 'permission or question hook' : `screen check failed: ${dialog}`)
      return
    }
    if (working) {
      report('busy', 'turn in progress')
      return
    }
    if (!idle) {
      if (state === 'waiting') {
        report('missing', 'no SessionStart seen')
        watchdog()
      }
      return
    }
    if (manual) {
      report('idle', 'manual terminal input')
      return
    }
    if (!screenSeen && state === 'timeout') {
      return
    }
    if (!screenSeen || settling) {
      report('idle', !screenSeen ? 'awaiting first screen' : 'settling after idle hook')
      return
    }
    clearTimeout(stale)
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
  function checkedLine(text: string) {
    const reason = pending() ? 'terminal output pending' : veto()
    if (
      outbound.active() ||
      state !== 'ready' ||
      !idle ||
      working ||
      manual ||
      question ||
      closed ||
      reason
    ) {
      record(`write refused: ${reason || lastReason}`)
      throw new Error('Check the prompt in Terminal before sending.')
    }
    const line = (agent === 'claude' ? text : text.trim()).replace(/\r\n?/g, '\n')
    if (
      !line.trim() ||
      [...line].some((c) => (c !== '\n' && c.charCodeAt(0) < 32) || c.charCodeAt(0) === 127)
    ) {
      throw new Error('Open Terminal to enter this message.')
    }
    return line
  }
  function ask(text: string) {
    const line = checkedLine(text)
    clearTimeout(stale)
    outbound.start(line)
  }
  const opening = setTimeout(() => {
    if (!screenSeen && !working && !question && !manual) {
      report('timeout', 'no visible output after 10 seconds')
    }
  }, 10000)
  record('ready=false: no SessionStart seen')
  watchdog()
  return {
    ask,
    retry: outbound.retry,
    visible: () => screenSeen,
    missing,
    event(name: string) {
      if (closed) {
        return
      }
      if (
        question &&
        !['PostToolUse', 'PostToolUseFailure', 'Stop', 'UserPromptSubmit'].includes(name)
      ) {
        record('ignored: question pending')
        return
      }
      if (name === 'idle_prompt' && (manual || outbound.active() || working)) {
        record('ignored: terminal in use')
        return
      }
      if (name === 'UserPromptSubmit') {
        outbound.clear()
      } else if (outbound.active()) {
        outbound.fail('hook during submit')
      }
      clearTimeout(settle)
      settling = false
      question = false
      manual = false
      idle = ''
      watchdog()
      if (name === 'SessionStart' || name === 'Stop' || name === 'idle_prompt') {
        idle = name
        working = false
        settling = true
        if (!task && state !== 'timeout') {
          report('idle', `${name} received`)
        }
        // Start the guard interval once per hook. Repaints and resize events never restart it.
        settle = setTimeout(() => {
          settling = false
          check()
        }, 2000)
        check()
      } else if (name === 'PermissionRequest' || name === 'Notification') {
        question = true
        working = false
        report('waiting', 'permission or question hook')
      } else {
        working = true
        report('busy', 'turn in progress')
      }
    },
    feed(data: Buffer) {
      const current = ++revision
      parser.feed(data, () => {
        if (!closed && current === revision) {
          parsed = current
          if (!screenSeen && parser.text().trim()) {
            screenSeen = true
            clearTimeout(opening)
            record('visible terminal output')
            if ((!idle && !state) || state === 'timeout') {
              report('opening', 'waiting for session signal')
            }
          }
          check()
        }
      })
    },
    send(c: Command) {
      if (closed) {
        return
      }
      if (
        c.action === 'size' &&
        c.x &&
        c.y &&
        [c.x, c.y].every((v) => Number.isInteger(v) && v > 0 && v <= 600)
      ) {
        if (
          agent === 'codex' &&
          outbound.active() &&
          (parser.size()[0] !== c.x || parser.size()[1] !== c.y)
        ) {
          outbound.fail('terminal resized')
        }
        parser.resize(c.x, c.y)
        write({ cols: c.x, rows: c.y })
        check()
      }
      if (c.action === 'slash' && c.text) {
        const line = checkedLine(c.text)
        manual = true
        report('idle', 'manual terminal input')
        write({ data: `${line}\r` })
      }
      if (c.action === 'input' && c.text) {
        if (!terminalReply(c.text)) {
          outbound.fail('manual terminal input')
          task = ''
          manual = c.text !== String.fromCharCode(27)
          record(manual ? 'input from Terminal' : 'escape from Terminal')
          if (manual && state === 'ready') {
            report('idle', 'manual terminal input')
          }
        } else {
          record('terminal protocol reply')
        }
        write({ data: c.text })
      }
    },
    close() {
      clearTimeout(opening)
      closed = true
      outbound.clear()
      clearTimeout(settle)
      clearTimeout(stale)
      parser.dispose()
    }
  }
}
