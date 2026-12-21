// Without a live program the terminal shows what stood there last, with a quiet sign: it opens,
// it could not open and why, or it is paused.
import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Button } from '@/components/ui/button'
import { bridge, command, send } from './client'
import { Motion } from './Motion'
import { followTheme } from './terminal-theme'
import type { Chat, View } from './shared'

const EVERY = 5000

/** Hands over what a terminal shows, at most every few seconds and only when it changed. */
export function keepPicture(term: Terminal, id: string) {
  const maker = new SerializeAddon()
  term.loadAddon(maker)
  let timer: ReturnType<typeof setTimeout> | undefined
  let last = ''
  function keep() {
    timer = undefined
    const text = maker.serialize({ scrollback: 0, excludeModes: true })
    if (text.trim() && text !== last) {
      last = text
      const { cols, rows } = term
      void bridge
        .command({ action: 'keepScreen', id, text: JSON.stringify({ cols, rows, text }) })
        .catch(() => undefined)
    }
  }
  const seen = term.onWriteParsed(() => (timer ??= setTimeout(keep, EVERY)))
  return () => {
    clearTimeout(timer)
    seen.dispose()
  }
}

function Picture({ id, font, found }: { id: string; font: number; found: (yes: boolean) => void }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = el.current
    let term: Terminal | undefined
    let gone = false
    let colors: MutationObserver | undefined
    found(false)
    void command<string>({ action: 'lastScreen', id })
      .then((saved) => {
        if (gone || !root || !saved) {
          return
        }
        const { cols, rows, text } = JSON.parse(saved)
        const made = new Terminal({
          cols,
          rows,
          disableStdin: true,
          cursorInactiveStyle: 'none',
          minimumContrastRatio: 4.5,
          fontSize: font,
          scrollback: 0,
          fontFamily: getComputedStyle(document.body).getPropertyValue('--font-mono').trim()
        })
        term = made
        colors = followTheme(root, made)
        made.open(root)
        made.write(text, () => !gone && found(true))
      })
      .catch(() => undefined)
    return () => {
      gone = true
      colors?.disconnect()
      term?.dispose()
    }
  }, [id, font, found])
  return <div ref={el} className="shell-surface" inert aria-hidden="true" />
}

/** No live program, and nothing that needs the whole page: then what stood there last stays. */
export const lasting = (view: View, n: Chat) =>
  !!n.coming ||
  (n.state === 'Paused' && !n.screen && !n.terminalIssue && !view.launchError && !view.blocked)

export function LastScreen({ node, font }: { node: Chat; font: number }) {
  const [drawn, found] = useState(false)
  const name = node.agent === 'claude' ? 'Claude' : 'Codex'
  const slow = node.coming === 'opens' && !!node.terminalIssue
  const says = node.line && node.coming !== 'opens' && node.line !== 'Opening' ? node.line : ''
  const button = (label: string, press: () => void) => (
    <Button size="sm" variant="outline" onClick={press}>
      {label}
    </Button>
  )
  const open = () => send('continue', node.id)
  return (
    <div className="last-screen" data-drawn={drawn}>
      <Picture id={node.id} font={font} found={found} />
      <div className="last-screen-sign">
        {node.coming ? (
          <Motion>{slow ? `${name} is slow to open…` : says || `Opening ${name}…`}</Motion>
        ) : (
          <span role="status">{node.line || 'Paused'}</span>
        )}
        {says.startsWith('Waiting for free') && button('Open now', open)}
        {slow && button('Try again', () => send('retryTerminal', node.id, node.screen))}
        {!node.coming && button(node.line ? 'Try again' : 'Continue', open)}
      </div>
    </div>
  )
}
