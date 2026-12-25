import type { Command } from './shared'
import { newSize } from './screen-report'

type Grid = [cols: number, rows: number]

export type TerminalStart = { agent: string; size?: Grid }
/** The window at the program's own computer; every other one has the name of its connection. */
const HERE = 'window'
/**
 * A small window does not make a large one smaller than this: Claude's box and some twelve lines
 * above it stay readable. The small one then shows the last rows, where the box is.
 */
const LEAST: Grid = [30, 16]

/**
 * How large each terminal is. All agents share one pane, so a hidden program needs its size before
 * the first line wraps. A terminal has one size: the smaller of what fits in the windows that show
 * it now, so that each of them shows all of it. A command without a size says that a window stopped.
 */
export function terminalGrid() {
  let measured: Grid | undefined
  const sizes = new Map<string, Grid>()
  const shown = new Map<string, Map<string, Grid>>()
  /** They may only look: what fits there is known, but has no say. */
  const silent = new Set<string>()
  /** The new size, when it changed. The last one stays while nobody looks. */
  function agree(id: string): Grid | undefined {
    const all = [...(shown.get(id) ?? [])].flatMap(([who, size]) => (silent.has(who) ? [] : [size]))
    const one = (i: 0 | 1) => {
      const room = all.map((size) => size[i])
      return Math.max(Math.min(...room), Math.min(LEAST[i], Math.max(...room)))
    }
    const next: Grid = [one(0), one(1)]
    if (all.length && `${sizes.get(id)}` !== `${next}`) {
      sizes.set(id, next)
      return next
    }
  }
  return {
    start(id: string, background: boolean): Command | undefined {
      if (background && measured) {
        sizes.set(id, measured)
        return { action: 'size', id, x: measured[0], y: measured[1] }
      }
    },
    resize(id: string, command: Command, who = HERE) {
      const size = newSize(command)
      const windows = shown.get(id) ?? new Map<string, Grid>()
      shown.set(id, windows)
      if (size) {
        windows.set(who, size)
        measured = who === HERE ? size : measured
      } else {
        windows.delete(who)
      }
      return agree(id)
    },
    /** One that is gone shows nothing any more: the terminals that get another size by that. */
    leave(who: string) {
      silent.delete(who)
      return [...shown].flatMap(([id, windows]) => {
        const size = windows.delete(who) ? agree(id) : undefined
        return size ? [[id, size] as const] : []
      })
    },
    /** Whether what fits in its windows counts: the terminals that get another size by that. */
    counts(who: string, yes: boolean) {
      if (yes) {
        silent.delete(who)
      } else {
        silent.add(who)
      }
      return [...shown].flatMap(([id, windows]) => {
        const size = windows.has(who) ? agree(id) : undefined
        return size ? [[id, size] as const] : []
      })
    },
    current: (id: string) => sizes.get(id),
    close(id: string) {
      sizes.delete(id)
      shown.delete(id)
    }
  }
}

// The size goes in the text itself, to the very place from where it holds. A window that does not
// know the sign draws nothing for it.
const SIGN = `${String.fromCharCode(27)}]5151;`
const END = String.fromCharCode(7)
const SIZE = new RegExp(`${SIGN.replace(']', '\\]')}(\\d+);(\\d+)${END}`)
export const sizeSign = ([cols, rows]: Grid) => `${SIGN}${cols};${rows}${END}`

/** What a program prints must not pass for the sign, also not in two parts: only Director says a size. */
export function withoutSigns() {
  let held = ''
  return (more: string) => {
    const text = (held + more).replaceAll(SIGN, SIGN.replace('5151', '-5151'))
    let part = Math.min(SIGN.length - 1, text.length)
    while (!text.endsWith(SIGN.slice(0, part))) {
      part--
    }
    held = SIGN.slice(0, part)
    return text.slice(0, text.length - part)
  }
}
/** The text in pieces, each with the size that holds after it. */
export function sizedText(text: string): { text: string; size?: Grid }[] {
  if (!text.includes(SIGN)) {
    return [{ text }]
  }
  const found = text.split(SIZE)
  return Array.from({ length: Math.ceil(found.length / 3) }, (_, i) => ({
    text: found[i * 3],
    size: newSize({ action: 'size', x: Number(found[i * 3 + 1]), y: Number(found[i * 3 + 2]) })
  }))
}
/** The last sign in it, or nothing. */
export function lastSign(text: string) {
  const at = text.lastIndexOf(SIGN)
  return at < 0 ? '' : text.slice(at, text.indexOf(END, at) + 1)
}
