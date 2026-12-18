import { usageScreen } from './usage-screen'
import { prompt } from './program-options'
import type { Chat, Command } from './shared'
import type { Event } from './provider'

export function programScreen(
  node: Chat,
  initial: string,
  receive: (e: Event) => void,
  write: (data: object) => void,
  unread: () => boolean
) {
  const parser = usageScreen()
  let permit = false,
    ready = false,
    closed = false,
    working = false,
    afterTurn = false
  let revision = 0
  let task = initial
  let state = ''
  let settle: ReturnType<typeof setTimeout> | undefined
  let stale: ReturnType<typeof setTimeout> | undefined
  function report(next: 'ready' | 'waiting' | 'missing' | 'busy' | 'blocked' | 'idle') {
    if (state !== next && !closed) {
      state = next
      receive({ screenState: next })
    }
  }
  function missing() {
    clearTimeout(stale)
    clearTimeout(settle)
    permit = ready = working = false
    task = ''
    if (state !== 'waiting') {
      report('missing')
    }
  }
  function watchdog() {
    clearTimeout(stale)
    stale = setTimeout(missing, 30000)
  }
  function recognized() {
    return (
      !closed && permit && !working && !unread() && prompt(parser.text(), node.agent, afterTurn)
    )
  }
  function ask(text: string) {
    if (!ready || !recognized()) {
      throw new Error('Check the prompt in Terminal before sending.')
    }
    const line = text.replace(/[\r\n]+/g, ' ').trim()
    if (!line || [...line].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
      throw new Error('Open Terminal to enter this message.')
    }
    permit = ready = false
    working = true
    report('busy')
    watchdog()
    write({ data: `${line}\r` })
  }
  function check() {
    if (closed) {
      return
    }
    clearTimeout(settle)
    ready = false
    const current = revision
    if (!permit || working) {
      return
    }
    settle = setTimeout(() => {
      if (closed || current !== revision || !permit || working) {
        return
      }
      clearTimeout(stale)
      ready = true
      if (task) {
        const first = task
        task = ''
        try {
          ask(first)
        } catch {
          report('blocked')
        }
      } else {
        report('ready')
      }
    }, 2000)
  }
  watchdog()
  return {
    ask,
    missing,
    event(name: string) {
      if (closed) {
        return
      }
      watchdog()
      if (name === 'SessionStart' || name === 'Stop') {
        afterTurn = name === 'Stop'
        working = false
        permit = true
        if (!task) {
          clearTimeout(stale)
          report('idle')
        }
        check()
      } else {
        permit = ready = false
        if (name === 'PermissionRequest' || name === 'Notification') {
          working = false
          report('waiting')
        } else {
          working = true
          report('busy')
        }
      }
    },
    feed(data: Buffer) {
      const current = ++revision
      ready = false
      parser.feed(data, () => {
        if (!closed && revision === current) {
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
        ready = false
        parser.resize(c.x, c.y)
        write({ cols: c.x, rows: c.y })
        check()
      }
      if (c.action === 'slash' && c.text) {
        if (
          !ready ||
          !recognized() ||
          [...c.text].some((k) => k.charCodeAt(0) < 32 || k.charCodeAt(0) === 127)
        ) {
          throw new Error('Check the prompt in Terminal before sending.')
        }
        ready = permit = false
        write({ data: `${c.text}\r` })
        return
      }
      if (c.action === 'input' && c.text) {
        task = ''
        permit = ready = false
        clearTimeout(settle)
        write({ data: c.text })
      }
    },
    close() {
      closed = true
      clearTimeout(settle)
      clearTimeout(stale)
      parser.dispose()
    }
  }
}
