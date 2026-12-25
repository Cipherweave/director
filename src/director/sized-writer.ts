import { sizedText } from './terminal-grid'

type Grid = [cols: number, rows: number]
type Part = { text: string; size?: Grid; done?: () => void }

/**
 * Writes a terminal's text part by part, each with the size that holds after it. xterm draws all
 * that waits before it takes a new size, so the next part waits until this one's size is taken.
 * A size costs time in a long history: the next one comes after four times what the last one took,
 * and one that is overtaken meanwhile is left out. So nobody holds up a window with sizes.
 */
export function sizedWriter(
  term: { write: (text: string, done: () => void) => void },
  take: (size: Grid) => void
) {
  const parts: Part[] = []
  let going = false
  let free = 0
  let ended = false
  function next() {
    const part = parts.shift()
    going = !!part && !ended
    if (!part || ended) {
      return
    }
    term.write(part.text, () => {
      const wait = part.size ? free - performance.now() : 0
      if (wait > 0 && !parts.some((p) => p.size)) {
        setTimeout(() => finish(part), wait)
      } else {
        finish(wait > 0 ? { ...part, size: undefined } : part)
      }
    })
  }
  function finish({ size, done }: Part) {
    if (ended) {
      return
    }
    if (size) {
      const from = performance.now()
      take(size)
      free = performance.now() + 4 * (performance.now() - from)
    }
    done?.()
    next()
  }
  function add(more: Part[]) {
    parts.push(...more)
    if (!going) {
      next()
    }
  }
  return {
    /** `sized` says that its text may hold sizes; `done` comes when all of it is drawn. */
    write(text: string, sized: boolean, done: () => void) {
      const more: Part[] = sized ? sizedText(text) : [{ text }]
      more.at(-1)!.done = done
      add(more)
    },
    /** In its turn: after all that came before. */
    size: (size: Grid) => add([{ text: '', size }]),
    then: (done: () => void) => add([{ text: '', done }]),
    end: () => void (ended = true)
  }
}
