// What ends up on the clipboard when text is copied out of a terminal.
/** The text of a program's copy request ("c;<base64>"); nothing for a request to read. */
export function copyRequest(data: string) {
  const body = data.slice(data.indexOf(';') + 1)
  if (!data.includes(';') || !body || body === '?') {
    return ''
  }
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))
  } catch {
    return ''
  }
}

/** Parts of a long chat that are not drawn now (Messages.tsx), each with its own words. */
const undrawn = new Map<Element, () => string>()
export function notDrawn(part: Element, words: () => string) {
  undrawn.set(part, words)
  return () => void undrawn.delete(part)
}

/** What the person marked, with the words of each part in between that is not drawn. */
export function marked() {
  const selection = getSelection()
  const whole =
    selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined
  const gaps = whole ? [...undrawn.keys()].filter((part) => whole.intersectsNode(part)) : []
  if (!selection || !whole || !gaps.length) {
    return { words: selection?.toString() ?? '', added: false }
  }
  gaps.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection
  const out: string[] = []
  // Only the browser writes what stands on the screen as it looks there, and only for what is marked.
  const drawn = (range: Range) => {
    selection.removeAllRanges()
    selection.addRange(range)
    out.push(selection.toString().trim())
  }
  const rest = whole.cloneRange()
  for (const part of gaps) {
    const before = rest.cloneRange()
    before.setEndBefore(part)
    if (!before.collapsed) {
      drawn(before)
    }
    out.push(undrawn.get(part)!())
    rest.setStartAfter(part)
  }
  drawn(rest)
  selection.setBaseAndExtent(anchorNode!, anchorOffset, focusNode!, focusOffset)
  return { words: out.filter(Boolean).join('\n\n'), added: true }
}

/**
 * A row of the map or the checklist is a button: a drag past its last letter adds an empty line.
 * Only words are copied. Text boxes and the terminal are not touched.
 */
export function copyWords(e: ClipboardEvent) {
  const from = e.target instanceof Element ? e.target : null
  if (from?.closest('input,textarea,.xterm')) {
    return
  }
  const { words, added } = marked()
  if (!words.trim() || (!added && !words.endsWith('\n'))) {
    return
  }
  e.clipboardData?.setData('text/plain', words.trim())
  e.preventDefault()
}

/** How close to the right edge a program that wraps by itself breaks its lines. */
const EDGE = 6
/**
 * A selection as the person means it: no spaces at the line ends, and a paragraph that a program
 * wrapped at the window's edge is one line again. A line counts as wrapped only when the next
 * line's first word had no room left on it and both belong to the same block.
 */
export function unwrapped(text: string, cols: number, start = 0) {
  const rows = text.split('\n').map((r) => r.replaceAll('\u00a0', ' ').trimEnd())
  const out: string[] = []
  // Where the text of the block so far begins; a list item's text begins after its mark.
  let room = 0
  rows.forEach((row, i) => {
    const before = rows[i - 1]
    const first = /^\s*(\S+)/.exec(row)?.[1] ?? ''
    const indent = row.length - row.trimStart().length
    const item = /^(?:[-*•●◦▪]|\d{1,3}[.)])\s/.test(row.trimStart())
    const drawn = /[│┃║─━═┌└├╭╰|]/
    const width = before === undefined ? 0 : before.length + (i === 1 ? start : 0)
    const wrapped =
      !!before?.trim() &&
      !!first &&
      !item &&
      !drawn.test(row) &&
      !drawn.test(before) &&
      (i === 1 || indent === room) &&
      width <= cols &&
      width + 1 + first.length > cols - EDGE
    if (wrapped) {
      out[out.length - 1] += ` ${row.trimStart()}`
      return
    }
    room = indent + (item ? (/^\S+\s+/.exec(row.trimStart())?.[0].length ?? 0) : 0)
    out.push(row)
  })
  return out.join('\n')
}
