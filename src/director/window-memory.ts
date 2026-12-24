import { app, type WebContents } from 'electron'
import { availableMemoryKB } from '../main/memory/system-memory-pressure'
import { reserve, share } from '../shared/agent-map/resources'

const EVERY = 5000
/** So long after it opened a window has its usual size. */
const SETTLES = 60000
/** A window loaded again is only watched for so long: it shows what it needs. */
const REST = 10 * 60000
/** In KB. `keep` is what stays free of this computer's memory, `least` that without the person's own share. */
type Look = { own: number; free: number; keep: number; least: number; now: number }

/**
 * When the window has to be loaded again: the computer is short of memory, the window has more
 * than doubled its size, and giving that back at least doubles what is free. It is urgent when
 * half of the least that stays free is gone too. Its size is the most it had in its
 * first minute, and of all windows since the app started the lowest counts. One that is large
 * again soon after loading needs that much: then its size is the most it had in ten minutes, the
 * lowest since. So nothing goes round in a circle, and the next window is judged anew.
 */
export function memoryRule() {
  let usual = Infinity
  let needs = 0
  let ours = false
  let opens: number | undefined
  let first = 0
  let most = 0
  let from = 0
  return {
    opened() {
      // One that ended by itself did grow: what it had is no need.
      needs = ours ? needs : 0
      ours = false
      opens = undefined
      first = most = 0
    },
    look({ own, free, keep, least, now }: Look): false | 'short' | 'urgent' {
      opens ??= now
      most = Math.max(most, own)
      if (now - from >= REST) {
        needs = Math.min(needs, most)
        most = own
        from = now
      }
      if (now - opens < SETTLES) {
        first = Math.max(first, own)
        return false
      }
      usual = Math.min(usual, first || own)
      const size = Math.max(usual, needs)
      if (own <= 2 * size || free >= keep || own - size < free) {
        return false
      }
      return free < least / 2 ? 'urgent' : 'short'
    },
    /** It is loaded again now. */
    again(now: number) {
      needs = Infinity
      ours = true
      from = now
    }
  }
}

let ours = false
/** The window process ended because it was loaded again here: that is no trouble. */
export const loadsAgain = () => ours

/**
 * What is lost when the window is loaded again. 2: a message on its way. 1: files not sent, the place
 * further up in a conversation, an open dialog or menu, and what stands in a field. Words to an agent
 * are kept.
 */
const HOLDS = `document.body.dataset.unsent === 'message' ? 2 : +([...document.querySelectorAll('.messages')].some((e) => e.scrollHeight - e.scrollTop - e.clientHeight > 48)
  || !!document.querySelector('body[data-unsent=files], dialog[open], [data-radix-popper-content-wrapper]')
  || !!document.activeElement?.matches('input, select, textarea:not(.composer *, .xterm *)'))`

const TOUCHES = ['keyDown', 'rawKeyDown', 'char', 'mouseDown', 'mouseUp', 'gestureTap']

/**
 * Ends the window's process and lets it open again (main.ts), before the computer runs out of
 * memory. Only the process gives everything back, also what waits for it outside its own memory.
 * The app and its agents go on, and words not sent yet are kept (unsent.ts). Someone who is busy is
 * interrupted only when it is urgent, and a message on its way always goes first.
 */
export function watchMemory(contents: WebContents, write: (line: string) => void) {
  const rule = memoryRule()
  let ready = 0
  let touched = false
  let pressed = false
  let asks = false
  contents.on('input-event', (_, { type }) => {
    touched ||= TOUCHES.includes(type)
    pressed = type === 'mouseDown' || (pressed && type !== 'mouseUp')
  })
  contents.on('render-process-gone', () => (ready = 0))
  contents.on('did-finish-load', () => {
    ours = touched = pressed = asks = false
    rule.opened()
    ready = Date.now()
  })
  function measure() {
    const pid = contents.getOSProcessId()
    const used = app.getAppMetrics().find((p) => p.pid === pid)?.memory
    const info = process.getSystemMemoryInfo()
    const free = availableMemoryKB(process.platform, info)
    if (!used || free === null) {
      return
    }
    const now = Date.now()
    const own = used.privateBytes ?? used.workingSetSize
    const memory = { free: free * 1024, total: info.total * 1024 }
    const keep = reserve({ at: now, memory, agents: [], limits: [] }, 'memory') / 1024
    const state = rule.look({ own, free, keep, least: share(memory) / 1024, now })
    return state && { state, own, free, now }
  }
  async function look() {
    if (!ready || asks || Date.now() - ready < EVERY) {
      return
    }
    const short = measure()
    const busy = touched || pressed
    touched = false
    if (!short) {
      return
    }
    // Asked at the last moment. Whoever types or clicks before the answer is there goes first.
    // No time limit on purpose: a computer that stands still answers late too, and a window that is
    // ended without an answer could take a message with it. One that hangs for good is left alone.
    const since = ready
    asks = true
    const holds = await contents.executeJavaScript(HOLDS)
    if (ready !== since) {
      return
    }
    asks = false
    // The answer may have come late: it still has to be true.
    const still = measure()
    if (!still || touched || holds === 2 || (still.state === 'short' && (busy || holds))) {
      return
    }
    const mb = (kb: number) => `${Math.round(kb / 1024)} MB`
    write(`window loaded again: it had taken ${mb(still.own)}, ${mb(still.free)} were free`)
    rule.again(still.now)
    ours = true
    ready = 0
    contents.forcefullyCrashRenderer()
  }
  const timer = setInterval(() => {
    if (contents.isDestroyed()) {
      clearInterval(timer)
      return
    }
    // No reading is no reason to load anything again.
    look().catch(() => (asks = false))
  }, EVERY)
  timer.unref()
}
