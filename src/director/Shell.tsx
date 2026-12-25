import { held, onMac } from './mac-keys'
import type { Chat } from './shared'
import { Motion } from './Motion'
import { terminalReply } from './terminal-dialog'
import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { bridge, send, command, report } from './client'
import { followReading, keepBar, pageHistory, resizeHistory } from './terminal-reading'
import { sizedWriter } from './sized-writer'
import { terminalCopy } from './terminal-copy'
import { followTheme } from './terminal-theme'
import { keepPicture } from './LastScreen'
import { FolderChoice, type Tab } from '../../design/agent-map/Tabs'
import { Button } from '@/components/ui/button'
export function TerminalIssue({ issue }: { issue: NonNullable<Chat['terminalIssue']> }) {
  return (
    <>
      <span role="status">{issue.reason}</span>
      {issue.output ? (
        <pre className="terminal-output">{issue.output}</pre>
      ) : (
        <small>No text was printed.</small>
      )}
    </>
  )
}

export function Shell({
  tab,
  active,
  font,
  recent,
  program,
  remote
}: {
  program?: { name: string; retry: () => void; issue?: Chat['terminalIssue'] }
  /** It runs on another computer. */
  remote?: boolean
  tab: Tab
  active: boolean
  font: number
  recent: string[]
}) {
  const [opening, setOpening] = useState(true)
  const [slow, setSlow] = useState(false)
  const el = useRef<HTMLDivElement>(null)
  const instance = useRef<Terminal | null>(null)
  const fitter = useRef<(() => void) | null>(null)
  const initialFont = useRef(font)
  const id = tab.id
  useEffect(() => {
    const root = el.current
    if (!root || !tab.live) {
      return
    }
    setOpening(true)
    setSlow(false)
    const timer = setTimeout(() => setSlow(true), 10000)
    let link = ''
    // A link opens with a click, whether the program marked it or only printed its address;
    // a right click offers Copy link.
    const over = { hover: (_e: MouseEvent, url: string) => (link = url), leave: () => (link = '') }
    const open = (_e: MouseEvent, url: string) => send('link', id, url)
    const term = new Terminal({
      linkHandler: { activate: open, ...over },
      minimumContrastRatio: 4.5,
      cursorStyle: 'bar',
      cursorInactiveStyle: 'none',
      fontSize: initialFont.current,
      scrollback: tab.terminal ? 10000 : 30000,
      fontFamily: getComputedStyle(document.body).getPropertyValue('--font-mono').trim(),

      cursorBlink: true,
      allowProposedApi: false
    })
    instance.current = term
    const fit = new FitAddon()
    fitter.current = resize
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon(open, over))
    term.open(root)
    const stopBar = keepBar(term)
    const copy = terminalCopy(term, root, () => !!root.offsetParent, remote)
    const menu = (e: MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      void command({ action: 'menu', text: copy.text(), link, paste: true }).catch(report)
    }
    root.addEventListener('contextmenu', menu)
    let visible = false
    const parsed = term.onWriteParsed(() => {
      const buffer = term.buffer.active
      for (let i = 0; i < term.rows; i++) {
        if (
          buffer
            .getLine(buffer.baseY + i)
            ?.translateToString(true)
            .trim()
        ) {
          visible = true
          clearTimeout(timer)
          setOpening(false)
          parsed.dispose()
          break
        }
      }
    })
    const picture = !tab.terminal ? keepPicture(term, id) : undefined
    const insert = async (files: File[]) => {
      for (const file of files) {
        const text = bridge.path(file)
        if (!text && file.size > 25 * 1024 * 1024) {
          throw new Error('Use a local path for files over 25 MB.')
        }
        const bytes = text ? undefined : new Uint8Array(await file.arrayBuffer())
        term.paste(
          await command<string>({ action: 'attachment', id, text, bytes, name: file.name })
        )
      }
    }
    function files(e: ClipboardEvent | DragEvent) {
      const data = 'clipboardData' in e ? e.clipboardData : e.dataTransfer
      if (data?.files.length) {
        e.preventDefault()
        e.stopImmediatePropagation()
        void insert(Array.from(data.files)).catch(report)
      }
    }
    root.addEventListener('paste', files, true)
    root.addEventListener('dragover', (e) => e.preventDefault())
    root.addEventListener('drop', files, true)
    let stopReading: (() => void) | undefined
    let quiet = true
    const drawn = () => void command({ action: 'drawn', id }).catch(() => undefined)
    const writer = sizedWriter(term, agree)
    const off = bridge.output((key, text, start) => {
      if (key !== id) {
        return
      }
      if (start) {
        if (start.size) {
          writer.size(start.size)
        }
        stopReading?.()
        stopReading = followReading(term, start.agent)
      }
      quiet = false
      // Only then comes the next part (terminal-feed.ts): a slow window never collects text.
      // Only agents are shown in several windows.
      writer.write(text, !tab.terminal, drawn)
    })
    // Nothing for ten seconds: an answer that was lost holds up nothing for longer.
    const lost = setInterval(() => {
      if (quiet) {
        drawn()
      }
      quiet = true
    }, 10000)
    term.onData((text) => {
      if (!terminalReply(text)) {
        copy.typed()
      }
      if (visible || terminalReply(text)) {
        send('input', id, text)
      }
    })
    const agent = !tab.terminal
    term.attachCustomKeyEventHandler((e) => {
      if (agent && pageHistory(term, e)) {
        e.preventDefault()
        return false
      }
      const app = held(e) && (/^[1-9]$/.test(e.key) || e.key === ',')
      if (!e.altKey && (app || (e.ctrlKey && e.key === 'Tab'))) {
        return false
      }
      if ((held(e) || (e.metaKey && !onMac())) && !e.altKey && e.type === 'keydown') {
        const key = e.key.toLowerCase()
        // Ctrl+C copies a selection and interrupts the program when there is none;
        // Ctrl+Shift+C always copies. Ctrl+V and Ctrl+Shift+V paste. On a Mac Cmd+C and Cmd+V do
        // that, and Ctrl+C and Ctrl+V go to the program.
        if (key === 'c' && copy.copy(e.shiftKey || onMac())) {
          e.preventDefault()
          return false
        }
        if (key === 'v') {
          e.preventDefault()
          send('paste', id)
          return false
        }
      }
      return true
    })
    // Several windows may show one terminal: each says what fits in it, or that it shows nothing now,
    // and its program's computer answers with the size that holds for all (terminal-grid.ts).
    let agreed = false
    let fits: string | undefined
    let telling: ReturnType<typeof setTimeout> | undefined
    function resize() {
      const shown = !!root?.clientWidth && !!root.clientHeight && !document.hidden
      const size = shown ? fit.proposeDimensions() : undefined
      if (shown && !(size && Number.isFinite(size.cols) && Number.isFinite(size.rows))) {
        return
      }
      if (size && !agreed) {
        resizeHistory(term, size.cols, size.rows)
      }
      const { cols: x, rows: y } = size ?? { cols: 0, rows: 0 }
      const next = `${[x, y]}`
      if (fits === next) {
        return
      }
      // A window that is dragged has many sizes: the program draws its screen anew for the last one.
      const dragged = !!x && !!fits && fits !== '0,0'
      fits = next
      clearTimeout(telling)
      const tell = () =>
        void command<unknown>({ action: 'size', id, x, y })
          // Its program ended: nobody says a size any more, and this window has its own again.
          .then((answer) => answer === 'own' && size && writer.then(() => alone(next)))
          .catch(report)
      if (dragged) {
        telling = setTimeout(tell, 120)
      } else {
        tell()
      }
      place()
    }
    function alone(asked: string) {
      agreed = false
      const size = fits === asked ? fit.proposeDimensions() : undefined
      if (size) {
        resizeHistory(term, size.cols, size.rows)
      }
      place()
    }
    function agree([cols, rows]: [number, number]) {
      agreed = true
      resizeHistory(term, cols, rows)
      place()
    }
    /** As long as it has another size than this window, its last rows stand at the bottom. */
    function place() {
      root?.toggleAttribute('data-shared', agreed && fits !== `${[term.cols, term.rows]}`)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(root)
    document.addEventListener('visibilitychange', resize)
    const colors = followTheme(root, term)
    resize()
    copy.replaying(true)
    void command({ action: 'attach', id })
      .catch(report)
      .finally(() => term.write('', () => copy.replaying(false)))
    return () => {
      copy.dispose()
      picture?.()
      root.removeEventListener('paste', files, true)
      root.removeEventListener('drop', files, true)
      clearTimeout(timer)
      clearInterval(lost)
      colors.disconnect()
      observer.disconnect()
      document.removeEventListener('visibilitychange', resize)
      clearTimeout(telling)
      off()
      writer.end()
      stopReading?.()
      stopBar()
      void command({ action: 'size', id, x: 0, y: 0 }).catch(() => undefined)
      // Nothing more is kept for it: opened again it gets its whole text.
      void command({ action: 'drawn', id, force: true }).catch(() => undefined)
      term.dispose()
      instance.current = null
      fitter.current = null
    }
  }, [id, tab.live, tab.terminal])
  useEffect(() => {
    const t = instance.current
    if (t && active && !opening) {
      t.options.fontSize = font
      // Whoever gives an agent a name on the map types on there.
      if (!document.activeElement?.closest('.map-rename')) {
        t.focus()
      }
      fitter.current?.()
    }
  }, [active, font, tab.live, opening])
  return (
    <div className="plain-shell" hidden={!active}>
      {tab.live ? (
        <>
          <div ref={el} className="shell-surface" inert={opening} />
          {opening && (
            <div className="shell-rest shell-opening">
              {(program ? program.issue : slow) ? (
                <>
                  {program?.issue ? (
                    <TerminalIssue issue={program.issue} />
                  ) : (
                    <span role="status">The terminal hasn’t shown a prompt after 10 seconds.</span>
                  )}
                  <Button size="sm" onClick={program?.retry ?? (() => send('retryShell', id))}>
                    Retry
                  </Button>
                </>
              ) : (
                <Motion>{`Opening ${program?.name ?? 'terminal'}…`}</Motion>
              )}
            </div>
          )}
        </>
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
