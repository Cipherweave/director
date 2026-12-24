// Copying out of a terminal. Two kinds of selection exist there. A program that takes over the
// mouse (Claude's full screen view) selects by itself and hands the text over with its own copy
// request, OSC 52. Everywhere else the terminal's own selection is used.
import type { Terminal } from '@xterm/xterm'
import { copyText } from './Copy'
import { copyRequest, unwrapped } from './copied-text'

/** How long after a press or a key a program's copy request still belongs to it. */
const RECENT = 2000

/** The mouse and the keys of one terminal, as far as copying goes. */
export function terminalCopy(
  term: Terminal,
  root: HTMLElement,
  live: () => boolean,
  /** The program runs on another computer: only something selected with the mouse lets it at this clipboard. */
  remote = false
) {
  let held = '',
    pressed = 0,
    down = false,
    from = [0, 0],
    drawn = false,
    typedAt = 0,
    replay = false
  const request = term.parser.registerOscHandler(52, (data) => {
    const text = copyRequest(data)
    // Only what the person just did here, a selection or a typed copy command, may fill the
    // clipboard: never text that merely appears, earlier output, or a program out of sight.
    const mouse = Date.now() - pressed < RECENT && (!remote || drawn)
    if (text && !replay && live() && (mouse || (!remote && Date.now() - typedAt < RECENT))) {
      void copyText(text)
      if (mouse) {
        held = text
      }
    }
    return true
  })
  /** A selection, not a mere click: drawn over some way, or with a double click. */
  const select = (e: MouseEvent) => {
    drawn = e.detail > 1 || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > 4
  }
  const mouse = (e: MouseEvent) => {
    if (e.button === 0) {
      pressed = Date.now()
      if (e.type === 'mousedown') {
        down = true
        held = ''
        from = [e.clientX, e.clientY]
      }
      select(e)
    } else if (e.button === 2 && term.modes.mouseTrackingMode !== 'none') {
      // A right click is for our menu: the program would drop its selection.
      e.stopPropagation()
    }
  }
  const events = ['mousedown', 'mouseup'] as const
  events.forEach((name) => root.addEventListener(name, mouse, true))
  const up = (e: MouseEvent) => {
    if (e.button === 0 && down) {
      down = false
      pressed = Date.now()
      select(e)
    }
  }
  const key = () => (typedAt = Date.now())
  root.addEventListener('keydown', key, true)
  document.addEventListener('mouseup', up, true)
  const text = () => {
    const at = term.getSelectionPosition()
    return at ? unwrapped(term.getSelection(), term.cols, at.start.x) : held
  }
  return {
    text,
    /** Typing ends the program's selection. */
    typed: () => (held = ''),
    /** Output from before this view opened is being shown again. */
    replaying: (on: boolean) => (replay = on),
    /** Ctrl+C (keep: Ctrl+Shift+C). False when nothing is selected, so the key goes to the program. */
    copy(keep: boolean) {
      const selected = text()
      if (!selected) {
        return keep
      }
      void copyText(selected)
      if (!keep) {
        if (held && !term.hasSelection()) {
          // Claude ends its own selection on a right click, and does nothing else with it.
          term.input('\x1b[<2;1;1M\x1b[<2;1;1m', false)
          held = ''
        }
        term.clearSelection()
      }
      return true
    },
    dispose() {
      request.dispose()
      events.forEach((name) => root.removeEventListener(name, mouse, true))
      root.removeEventListener('keydown', key, true)
      document.removeEventListener('mouseup', up, true)
    }
  }
}
