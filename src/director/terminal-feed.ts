import type { BrowserWindow } from 'electron'
import { oneAtATime } from './one-at-a-time'
import { screenTail } from './screen-tail'
import { lastSign, type TerminalStart } from './terminal-grid'

type Feed = { more: (text: string) => void; taken: () => void; end: () => void }
/** The terminal's own: all it keeps (screen-tail.ts), and how its program draws the screen anew. */
type Own = { text?: () => string; redraw?: () => void }
const feeds = new Map<string, Feed>()
const RESET = '\u001bc'

/**
 * Text of a terminal goes to the window as the view does: the next part only when the last one is
 * drawn, and then all that came meanwhile. When that is more than a terminal opened later gets, it
 * gets the same as that one: all the terminal keeps, with its modes, on an empty screen.
 */
function terminalFeed(win: BrowserWindow, id: string, { text: kept, redraw }: Own): Feed {
  let waiting = screenTail()
  let some = false
  // What is cut off may have said the size.
  let size = ''
  // One on another computer keeps nothing here.
  const all = kept ? undefined : screenTail()
  const whole = kept ?? all!.text
  function send() {
    if (!some || win.isDestroyed()) {
      return false
    }
    const cut = waiting.cut()
    win.webContents.send('terminal', id, cut ? RESET + size + whole() : waiting.text())
    waiting = screenTail()
    some = false
    if (cut) {
      redraw?.()
    }
    return true
  }
  const parts = oneAtATime(send)
  return {
    more(text) {
      size = lastSign(text) || size
      all?.feed(text)
      waiting.feed(text)
      some = true
      parts.request()
    },
    taken: parts.taken,
    end: () => void send()
  }
}
/**
 * A terminal opens, but its text is not there yet: nothing goes to it meanwhile. The answer says
 * whether it still waits, or left the window or opened once more since.
 */
export function awaitTerminal(id: string) {
  const none = { more() {}, taken() {}, end() {} }
  feeds.set(id, none)
  return () => feeds.get(id) === none
}
/** A terminal that opens in the window begins anew: nothing that went before counts. */
export function openTerminal(
  win: BrowserWindow,
  id: string,
  own: Own = {},
  start?: { text: string; as: TerminalStart }
) {
  feeds.set(id, terminalFeed(win, id, own))
  if (start && !win.isDestroyed()) {
    win.webContents.send('terminal', id, start.text, start.as)
  }
}
/** Only for one that is open in the window: another one gets its text when it opens. */
export const toTerminal = (id: string, text: string) => feeds.get(id)?.more(text)
export const terminalDrawn = (id: string) => feeds.get(id)?.taken()
/** The program ended: its last words do not wait. */
export function closeTerminal(id: string) {
  feeds.get(id)?.end()
  feeds.delete(id)
}
/** It is no longer in the window, or none is. */
export const leaveTerminal = (id?: string) => void (id ? feeds.delete(id) : feeds.clear())
