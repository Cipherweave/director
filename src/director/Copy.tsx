import { useState } from 'react'
import { Check, Copy as CopyIcon } from 'lucide-react'
import { command, report } from './client'
import { marked } from './copied-text'

/** Puts text on the clipboard through the app, so it works in every pane. */
export const copyText = (text: string) =>
  text ? command({ action: 'copy', text }).catch(report) : Promise.resolve()

/** The small Copy control that shows while the pointer is on a chat message. */
export function Copy({ text }: { text: string }) {
  const [done, set] = useState(false)
  return (
    <button
      type="button"
      className="copy"
      aria-label={done ? 'Copied' : 'Copy message'}
      title={done ? 'Copied' : 'Copy'}
      onClick={() =>
        void copyText(text).then(() => {
          set(true)
          setTimeout(() => set(false), 1800)
        })
      }
    >
      {done ? <Check /> : <CopyIcon />}
    </button>
  )
}

/** One right click menu for the window: Copy a selection, Copy link, Paste where one can type. */
export function contextMenu() {
  const show = (e: MouseEvent) => {
    if (e.defaultPrevented || !(e.target instanceof Element)) {
      return
    }
    const text = marked().words
    const link = e.target.closest('a')?.href
    const paste = !!e.target.closest('textarea, input, [contenteditable="true"]')
    if (text || link || paste) {
      e.preventDefault()
      void command({ action: 'menu', text, link, paste }).catch(report)
    }
  }
  document.addEventListener('contextmenu', show)
  return () => document.removeEventListener('contextmenu', show)
}
