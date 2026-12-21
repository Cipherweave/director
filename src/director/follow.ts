/**
 * Follows the end of a conversation, until the person moves up. Any move up of theirs lets go at
 * once: wheel, touchpad, scrollbar, keys, marking text, opening a step. Only the very end, the
 * button or a message of their own takes it up again. Nothing else decides this.
 */
const END = 1
/** How long a move may still come from the last key, wheel or touch: keys and wheels glide. */
const GLIDE = 1500

export function followEnd(el: HTMLElement, changed: (away: boolean) => void) {
  let follows = true
  let held = false
  let glide = 0
  let touched = -GLIDE
  let away = false
  let top = el.scrollTop
  let height = el.scrollHeight
  const listening = new AbortController()
  const below = () => el.scrollHeight - el.scrollTop - el.clientHeight
  const tell = () => {
    const now = !follows && below() > END
    if (now !== away) {
      away = now
      changed(away)
    }
  }
  const still = () => {
    cancelAnimationFrame(glide)
    glide = 0
  }
  function release() {
    follows = false
    still()
    tell()
  }
  /** Its event comes later: noted here, so it is never taken for a move of the person. */
  function to(next: number) {
    el.scrollTop = next
    top = el.scrollTop
    height = el.scrollHeight
  }
  // Frame by frame and not the browser's own smooth scroll: that one falls behind when much comes,
  // and fights the wheel.
  function step() {
    glide = 0
    if (!follows || held) {
      return
    }
    const left = below()
    if (left <= 2) {
      to(el.scrollHeight)
      return
    }
    to(el.scrollTop + Math.max(1, left * 0.3))
    glide = requestAnimationFrame(step)
  }
  function end(smooth = false) {
    if (follows && !held && below() > 0) {
      // A window that is not seen draws no frames.
      if (smooth && !el.ownerDocument.hidden) {
        glide ||= requestAnimationFrame(step)
      } else {
        still()
        to(el.scrollHeight)
      }
    }
    tell()
  }
  function resume(smooth = false) {
    follows = true
    held = false
    end(smooth)
  }
  function moved(now: number) {
    const up = top - el.scrollTop
    const person = held || now - touched < GLIDE || el.scrollHeight === height
    top = el.scrollTop
    height = el.scrollHeight
    if (up > 0 && person && below() > END) {
      release()
    } else if (up < 0 && below() <= END) {
      follows = true
    }
    tell()
  }
  const marked = () => {
    const marks = el.ownerDocument.getSelection()
    return !!marks && !marks.isCollapsed && el.contains(marks.anchorNode)
  }
  /** A box of its own under the pointer (a step's text) that can still go up takes the wheel. */
  function inner(from: EventTarget | null) {
    for (let e = from as HTMLElement | null; e && e !== el; e = e.parentElement) {
      if (e.scrollTop > 0) {
        return true
      }
    }
    return false
  }
  const on = <K extends keyof HTMLElementEventMap>(
    name: K,
    act: (e: HTMLElementEventMap[K]) => void,
    target: EventTarget = el
  ) =>
    target.addEventListener(name, act as EventListener, {
      passive: true,
      capture: true,
      signal: listening.signal
    })
  on('scroll', (e) => {
    if (e.target === el) {
      moved(performance.now())
    }
  })
  on('wheel', (e) => {
    if (e.ctrlKey) {
      return
    }
    touched = performance.now()
    if (e.deltaY < 0 && el.scrollTop > 0 && !inner(e.target)) {
      release()
    } else if (e.deltaY > 0 && below() <= END) {
      resume()
    }
  })
  // A key scrolls what was clicked last, also when no element has the focus.
  let mine = false
  on('pointerdown', (e) => void (mine = el.contains(e.target as Node)), el.ownerDocument)
  const key = (e: KeyboardEvent) => {
    const at = e.target as HTMLElement
    if (!el.contains(at) && !(mine && at === el.ownerDocument.body)) {
      return
    }
    touched = performance.now()
    const up = ['ArrowUp', 'PageUp', 'Home'].includes(e.key) || (e.key === ' ' && e.shiftKey)
    if (up && el.scrollTop > 0 && !inner(at)) {
      release()
    }
  }
  on('keydown', key, el.ownerDocument)
  on('touchmove', () => {
    touched = performance.now()
  })
  // While the button is down nothing moves under it: the scrollbar, a click, text being marked.
  on('pointerdown', (e) => {
    held = e.button === 0
  })
  on('pointermove', () => {
    if (held && marked()) {
      release()
    }
  })
  const letGo = () => {
    if (held) {
      held = false
      touched = performance.now()
      if (marked()) {
        release()
      }
      end()
    }
  }
  on('pointerup', letGo, el.ownerDocument)
  on('pointercancel', letGo, el.ownerDocument)
  on('click', (e) => {
    const opener = (e.target as HTMLElement).closest?.('summary, [aria-expanded]')
    if (opener && el.contains(opener)) {
      release()
    }
  })
  // A picture gets its height when it has loaded.
  on('load', () => end())
  const size = new ResizeObserver(() => end())
  size.observe(el)
  return {
    /** Something came or grew: goes to the end only while it follows. */
    end,
    /** The button, or a message of the person: to the end, and follow again. */
    resume,
    follows: () => follows,
    /** Lets go without a move: after an own click that made the page longer. */
    release,
    stop() {
      still()
      listening.abort()
      size.disconnect()
    }
  }
}
export type Follow = ReturnType<typeof followEnd>
