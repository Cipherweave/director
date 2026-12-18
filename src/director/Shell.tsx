import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { bridge, send, command, report } from './client'
import { FolderChoice, type Tab } from '../../design/agent-map/Tabs'
import { Button } from '@/components/ui/button'
export function Shell({
  tab,
  active,
  font,
  recent
}: {
  tab: Tab
  active: boolean
  font: number
  recent: string[]
}) {
  const el = useRef<HTMLDivElement>(null)
  const instance = useRef<Terminal | null>(null)
  const fitter = useRef<FitAddon | null>(null)
  const id = tab.id
  useEffect(() => {
    const root = el.current
    if (!root || !tab.live) {
      return
    }
    const term = new Terminal({
      scrollback: 10000,

      cursorBlink: true,
      allowProposedApi: false
    })
    instance.current = term
    const fit = new FitAddon()
    fitter.current = fit
    term.loadAddon(fit)
    term.loadAddon(
      new WebLinksAddon((e, url) => {
        if (e.ctrlKey || e.metaKey) {
          send('link', id, url)
        }
      })
    )
    term.open(root)
    const off = bridge.output((key, text) => {
      if (key === id) {
        term.write(text)
      }
    })
    term.onData((text) => send('input', id, text))
    term.onResize(({ cols, rows }) => {
      void command({ action: 'size', id, x: cols, y: rows }).catch(report)
    })
    term.attachCustomKeyEventHandler((e) => {
      if (e.ctrlKey && !e.altKey && (e.key === 'Tab' || /^[1-9]$/.test(e.key) || e.key === ',')) {
        return false
      }
      if ((e.ctrlKey || e.metaKey) && e.type === 'keydown') {
        if (e.key.toLowerCase() === 'c' && term.hasSelection()) {
          e.preventDefault()
          void navigator.clipboard.writeText(term.getSelection()).catch(report)
          term.clearSelection()
          return false
        }
        if (e.key.toLowerCase() === 'v' && e.shiftKey) {
          e.preventDefault()
          send('paste', id)
          return false
        }
      }
      return true
    })
    function resize() {
      if (root?.clientWidth && root.clientHeight) {
        fit.fit()
      }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(root)
    function theme() {
      const style = getComputedStyle(document.body)
      term.options.theme = {
        background: style.backgroundColor,
        foreground: style.color,
        cursor: style.color
      }
    }
    const colors = new MutationObserver(theme)
    colors.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    theme()
    resize()
    send('attach', id)
    return () => {
      colors.disconnect()
      observer.disconnect()
      off()
      term.dispose()
      instance.current = null
    }
  }, [id, tab.live])
  useEffect(() => {
    const t = instance.current
    if (t && active) {
      t.options.fontSize = font
      t.focus()
      fitter.current?.fit()
    }
  }, [active, font, tab.live])
  return (
    <div className="plain-shell" hidden={!active}>
      {tab.live ? (
        <div ref={el} className="shell-surface" />
      ) : (
        <div className="shell-rest">
          <FolderChoice
            folder={tab.folder}
            recent={recent}
            choose={(path) => send('shell', id, path)}
          />
          <Button disabled={!tab.folder} onClick={() => send('shell', id)}>
            Open terminal
          </Button>
        </div>
      )}
    </div>
  )
}
