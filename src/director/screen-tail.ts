// What a terminal opened later gets: the last part of what its program wrote. A program says only
// once, at its start, that it draws the whole screen and follows the mouse. When that start is cut
// off, the wheel scrolls nothing. So the modes in force at the cut are kept and said again first.
const ESC = String.fromCharCode(27)
const MODE = new RegExp(`${ESC}\\[\\?([\\d;]+)([hl])`, 'g')
/** A program that draws the whole screen keeps its own history; another one's is this text. */
const DRAWN = 1024 * 1024
const PRINTED = 6 * DRAWN

export function screenTail(drawn = DRAWN, printed = PRINTED) {
  let text = ''
  let end = ''
  let cut = false
  const modes = new Map<string, string>()
  // What is in force now, which decides how much is worth keeping.
  let whole = false
  const said = () => [...modes].map(([mode, on]) => `${ESC}[?${mode}${on}`).join('') + text
  return {
    feed(more: string) {
      text += more
      // Never read `text` itself here: that copies all of it, for every small part.
      const recent = end + more
      end = recent.slice(-16)
      for (const [, list, on] of recent.matchAll(MODE)) {
        if (list.split(';').some((m) => m === '1049' || m === '47' || m === '1047')) {
          whole = on === 'h'
        }
      }
      const most = whole ? drawn : printed
      // Cut seldom, and a good piece each time: a busy program writes many small parts.
      if (text.length <= most * 1.25) {
        return
      }
      const at = text.slice(text.length - most).search(new RegExp(`${ESC}|\\n`))
      const keep = text.length - most + Math.max(0, at)
      for (const [, list, on] of text.slice(0, keep).matchAll(MODE)) {
        for (const mode of list.split(';')) {
          modes.delete(mode)
          modes.set(mode, on)
        }
      }
      text = text.slice(keep)
      cut = true
    },
    /** The start is missing: the picture has holes until the program draws it whole once more. */
    cut: () => cut,
    text: said,
    open(send: (text: string) => void, redraw: () => void) {
      if (text) {
        send(said())
      }
      if (cut) {
        redraw()
      }
    }
  }
}
