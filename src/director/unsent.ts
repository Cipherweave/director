import { useState } from 'react'
import { bridge } from './client'

// Words not sent yet, by the box they stand in. They are kept outside the window's own memory: a
// window that runs out of it is loaded again, and an update closes the app. This is the only
// place they are in: every box reads its own from here and writes nothing but its own.
const key = 'director-unsent'
type Next = string | ((now: string) => string)
let all: Record<string, string> | undefined
function words() {
  if (!all) {
    all = {}
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) || '{}')
      for (const [box, text] of Object.entries(saved ?? {})) {
        if (typeof text === 'string') {
          all[box] = text
        }
      }
    } catch {
      // Storage that is switched off or broken: the words hold until the window closes.
    }
  }
  return all
}
export const unsent = (box: string) => words()[box] ?? ''
let soon: ReturnType<typeof setTimeout> | undefined
/** An app that is killed loses a second of typing at the most. */
function toDrive() {
  soon ??= setTimeout(() => {
    soon = undefined
    bridge.keep()
  }, 1000)
}
export function keepUnsent(box: string, next: Next) {
  const text = typeof next === 'string' ? next : next(unsent(box))
  const { [box]: _old, ...others } = words()
  all = text ? { ...others, [box]: text } : others
  try {
    localStorage.setItem(key, JSON.stringify(all))
    toDrive()
  } catch {
    // As above.
  }
}
/** Reads and writes any box, and draws again after a change made here. */
export function useUnsent() {
  const [, redraw] = useState(0)
  function keep(box: string, next: Next) {
    keepUnsent(box, next)
    redraw((n) => n + 1)
  }
  return { unsent, keep }
}
