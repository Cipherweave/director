import type { IMarker, Terminal } from '@xterm/xterm'
import type { Terminal as Headless } from '@xterm/headless'

type Screen = Terminal | Headless

/**
 * The line being read that could not be reached yet: while a program holds back its picture xterm
 * scrolls only as far as the old length. `off` is how far it stood from there: it changes as soon as
 * the person scrolls, and then their place counts.
 */
const unreached = new WeakMap<Screen, { marker: IMarker; off: number }>()
function takeUnreached(term: Screen) {
  const at = unreached.get(term)
  unreached.delete(term)
  if (at && !at.marker.isDisposed) {
    if (at.marker.line - term.buffer.normal.viewportY === at.off) {
      return at.marker
    }
    at.marker.dispose()
  }
}

export function resizeHistory(term: Screen, cols: number, rows: number) {
  if (term.cols === cols && term.rows === rows) {
    return
  }
  const buffer = term.buffer.normal
  // xterm counts wrapped rows against scrollback. Reserve space before narrowing, with a hard cap.
  if (cols < term.cols) {
    const needed = Math.min(50000, buffer.length * Math.ceil(term.cols / cols))
    if (needed > (term.options.scrollback ?? 0)) {
      term.options.scrollback = needed
    }
  }
  const normal = term.buffer.active.type === 'normal'
  const reading = normal && buffer.viewportY < buffer.baseY
  let line = buffer.viewportY
  while (reading && line > 0 && buffer.getLine(line)?.isWrapped) {
    line--
  }
  const marker =
    (normal && takeUnreached(term)) ||
    (reading ? term.registerMarker(line - buffer.baseY - buffer.cursorY) : undefined)
  let later = false
  try {
    term.resize(cols, rows)
    if (marker && !marker.isDisposed) {
      const target = Math.min(marker.line, buffer.baseY)
      term.scrollToLine(target)
      // xterm applies the first delta to the old scrollbar position when the height changes.
      if (buffer.viewportY !== target) {
        term.scrollToLine(target)
      }
      later = buffer.viewportY !== target && term.modes.synchronizedOutputMode
      if (later) {
        unreached.set(term, { marker, off: marker.line - buffer.viewportY })
      }
    }
  } finally {
    if (!later) {
      marker?.dispose()
    }
  }
}

/**
 * After a new size xterm leaves its scroll bar where it was if nothing is printed any more, and the
 * next turn of the wheel or page key goes on from that wrong place. A step away and back in the same
 * moment, never seen, puts the bar to the lines that stand there. While a program holds back its
 * picture the bar knows only the old length: the step waits until these lines are drawn, and then
 * goes to the line that was being read.
 */
export function keepBar(term: Terminal) {
  let frame = 0
  let waits = false
  function step() {
    const buffer = term.buffer.active
    const normal = buffer.type === 'normal'
    waits = term.modes.synchronizedOutputMode || (!normal && unreached.has(term))
    if (!waits && normal && buffer.baseY) {
      const marker = takeUnreached(term)
      const at = marker ? Math.min(marker.line, buffer.baseY) : buffer.viewportY
      marker?.dispose()
      term.scrollLines(at ? -1 : 1)
      term.scrollToLine(at)
    }
  }
  const resized = term.onResize(() => {
    // In the frame of the new size, after xterm knows how long the history is now.
    frame ||= requestAnimationFrame(() => {
      frame = 0
      step()
    })
  })
  const rendered = term.onRender(() => waits && step())
  return () => {
    cancelAnimationFrame(frame)
    resized.dispose()
    rendered.dispose()
  }
}

type Key = Pick<KeyboardEvent, 'key' | 'type'> &
  Partial<Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>>
export function pageHistory(term: Screen, e: Key) {
  const { key } = e
  if (e.type !== 'keydown' || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
    return false
  }
  const buffer = term.buffer.active
  if (
    (key !== 'PageUp' && key !== 'PageDown') ||
    buffer.type !== 'normal' ||
    !buffer.baseY ||
    term.modes.mouseTrackingMode !== 'none'
  ) {
    return false
  }
  term.scrollPages(key === 'PageUp' ? -1 : 1)
  return true
}

// Keep a position, never terminal text. A fresh session may print a different history.
function fingerprint(term: Screen, row: number) {
  const buffer = term.buffer.normal
  let value = 0
  let count = 0
  for (let i = row; i < buffer.length && count < 3; i++) {
    const wrap = buffer.getLine(i + 1)?.isWrapped
    const line = buffer.getLine(i)?.translateToString(!wrap) ?? ''
    for (let j = 0; j < line.length; j++) {
      value = (Math.imul(value, 31) + line.charCodeAt(j)) | 0
    }
    if (!wrap) {
      count++
      value = Math.imul(value, 31)
    }
  }
  return value
}

export type Place = { row: number; mark: number; cols: number; line: number }

export function readingPlace(term: Screen): Place | undefined {
  const buffer = term.buffer.active
  if (buffer.type === 'normal' && buffer.viewportY < buffer.baseY) {
    let row = buffer.viewportY
    while (row > 0 && buffer.getLine(row)?.isWrapped) {
      row--
    }
    let line = 0
    for (let i = 1; i <= row; i++) {
      if (!buffer.getLine(i)?.isWrapped) {
        line++
      }
    }
    return { row: buffer.viewportY, cols: term.cols, line, mark: fingerprint(term, row) }
  }
}

export function resumeReading(term: Screen, place: Place) {
  const { type, baseY, viewportY } = term.buffer.active
  if (type !== 'normal' || viewportY !== baseY) {
    return
  }
  const buffer = term.buffer.active
  let row = place.row
  if (place.cols !== term.cols) {
    // A replay at a different width can occupy a different number of screen rows.
    row = 0
    for (let line = 0; row < baseY && line < place.line;) {
      if (!buffer.getLine(++row)?.isWrapped) {
        line++
      }
    }
  }
  if (baseY <= row) {
    return 'pending'
  }
  let first = row
  while (first > 0 && buffer.getLine(first)?.isWrapped) {
    first--
  }
  if (place.mark && fingerprint(term, first) === place.mark) {
    term.scrollToLine(row)
  }
}

const key = 'terminal-places'
function places(): Map<string, Place> {
  try {
    return new Map(JSON.parse(localStorage.getItem(key) || '[]'))
  } catch {
    return new Map()
  }
}

export function followReading(term: Terminal, agent: string) {
  let pending = places().get(agent)
  let away = !!pending
  const render = term.onRender(() => {
    if (pending && resumeReading(term, pending) !== 'pending') {
      pending = undefined
    }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  function save() {
    timer = undefined
    if (term.buffer.active.type !== 'normal') {
      return
    }
    const place = readingPlace(term)
    if (!place && (!away || pending)) {
      return
    }
    pending = undefined
    away = !!place
    const saved = places()
    saved.delete(agent)
    if (place) {
      saved.set(agent, place)
    }
    try {
      localStorage.setItem(key, JSON.stringify([...saved].slice(-128)))
    } catch {
      // Scrolling still works when storage is unavailable.
    }
  }
  const scroll = term.onScroll(() => {
    if (
      term.buffer.active.type === 'normal' &&
      (away || term.buffer.active.viewportY < term.buffer.active.baseY)
    ) {
      timer ??= setTimeout(save, 150)
    }
  })
  const flush = () => {
    if (timer) {
      clearTimeout(timer)
      save()
    }
  }
  window.addEventListener('pagehide', flush)
  return () => {
    window.removeEventListener('pagehide', flush)
    flush()
    render.dispose()
    scroll.dispose()
  }
}
