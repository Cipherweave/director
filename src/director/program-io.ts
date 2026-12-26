import { quotePath, type Dialect } from './quote'
import type { Entry } from './workspace'
import type { BrowserWindow } from 'electron'
import type { Command, Chat } from './shared'
import { openLink } from './terminal'
import { awaitTerminal, closeTerminal, openTerminal, toTerminal } from './terminal-feed'
import { clip } from './clip'
import { providerPath, windows } from './runtime'
import { join, extname } from 'node:path'
import { root } from './runtime'
import { writeFile, mkdir } from 'node:fs/promises'
import { retryFile } from './file-writer'
import { randomUUID } from 'node:crypto'
import { sizeSign, terminalGrid, withoutSigns } from './terminal-grid'
import { printedHistory } from './terminal-history'
import type { programScreen } from './program-screen'
import type { screenTail } from './screen-tail'

const grid = terminalGrid()
type Send = (c: Command, send: (data: string) => void, sized?: () => void) => void
type Size = [cols: number, rows: number]
type Port = {
  agent: string
  /** The size the program has: a new one may still wait for a message being typed. */
  size?: Size
  send: Send
  text: () => string
  redraw: () => void
  history?: Promise<string>
}
const ports = new Map<string, Port>()
export function programPort(
  key: string,
  guard: ReturnType<typeof programScreen>,
  tail: ReturnType<typeof screenTail>,
  node: Chat
) {
  const prior = node.reloading && node.screen ? ports.get(node.screen) : undefined
  const size = node.screen && ports.get(node.screen)?.size
  const initial = grid.start(key, !!node.parent || !!node.screen)
  if (initial) {
    guard.send(initial)
  }
  let output: Out | undefined
  const printed = withoutSigns()
  ports.set(key, {
    agent: node.id,
    size: grid.current(key),
    text: tail.text,
    redraw: guard.redraw,
    history:
      prior?.agent === node.id && size
        ? printedHistory(prior.text(), size, prior.history)
        : undefined,
    send(c, send, sized) {
      if (c.action === 'attach') {
        output = send
        tail.open(send, guard.redraw)
      } else {
        guard.send(c, sized)
      }
    }
  })
  return {
    write(raw: string) {
      const text = printed(raw)
      tail.feed(text)
      output?.(text)
    },
    close() {
      grid.close(key)
      closeTerminal(key)
      ports.delete(key)
      fans.delete(key)
    }
  }
}
type Out = (data: string) => void
const fans = new Map<string, Map<string, Out>>()
/** One terminal, several watchers: each gets the screen so far once, then the live text. */
export function watchTerminal(key: string, who: string, out: Out) {
  const port = ports.get(key)
  if (!port) {
    return
  }
  const fan = fans.get(key) ?? new Map<string, Out>()
  fans.set(key, fan)
  fan.set(who, out)
  let first: Out | undefined = out
  port.send({ action: 'attach', id: key }, (text) => {
    if (first) {
      first(text)
    } else {
      fan.forEach((o) => o(text))
    }
  })
  first = undefined
}
export function unwatchTerminals(who: string) {
  fans.forEach((fan) => fan.delete(who))
  grid.leave(who).forEach(([key, size]) => resized(key, size))
}
/** One that may only look has no say in the size. An old Director does not say it again later. */
export function guestSizes(who: string, count: boolean) {
  grid.counts(who, count).forEach(([key, size]) => resized(key, size))
}
/** The program gets its new size, and every window that shows it hears it before the new picture. */
function resized(key: string, size: Size) {
  const port = ports.get(key)
  port?.send(
    { action: 'size', id: key, x: size[0], y: size[1] },
    () => undefined,
    () => {
      port.size = size
      fans.get(key)?.forEach((out) => out(sizeSign(size)))
    }
  )
}
/** Terminals that another computer sized just now, and whether it did so again since. */
const resting = new Map<string, boolean>()
/** Each new size draws the whole screen anew: however many another computer sends, the last counts. */
function sizedByGuest(key: string) {
  const next = grid.current(key)
  if (resting.has(key) || !next) {
    return void (next && resting.set(key, true))
  }
  resting.set(key, false)
  resized(key, next)
  setTimeout(() => {
    const more = resting.get(key)
    resting.delete(key)
    if (more && ports.has(key)) {
      sizedByGuest(key)
    }
  }, 120)
}
/** Without a program nobody agrees on a size: the window keeps its own. */
function size(key: string, c: Command, who?: string) {
  if (!ports.has(key)) {
    return 'own'
  }
  const next = grid.resize(key, c, who)
  if (next && who) {
    sizedByGuest(key)
  } else if (next) {
    resized(key, next)
  }
}
/** A guest's command for a terminal of the shared Director: only screens of that Director exist for it. */
export function remoteTerminal(
  c: Command,
  e: Entry,
  who: string,
  out: (id: string, text: string) => void
) {
  const node = e.view.board.nodes.find((n) => n.screen && n.screen === c.id)
  const screen = node?.screen
  if (!node || !screen) {
    return
  }
  if (c.action === 'attach') {
    const now = ports.get(screen)?.size
    if (now) {
      out(screen, sizeSign(now))
    }
    return watchTerminal(screen, who, (text) => out(screen, text))
  }
  if (c.action === 'size') {
    return size(screen, c, who)
  }
  if (c.action === 'attachment') {
    const folder = node.folder || e.view.folder
    return attachment(
      folder,
      '',
      c.bytes,
      c.name,
      windows && !folder.startsWith('/') ? 'cmd' : 'posix'
    )
  }
  if (c.action === 'slash' && (!c.text?.startsWith('/') || /[\r\n]/.test(c.text))) {
    throw new Error('Enter one command.')
  }
  ports.get(screen)?.send(c, () => undefined)
}
export async function terminalCommand(c: Command, win: BrowserWindow, node?: Chat) {
  const port = ports.get(c.id ?? '')
  if (!port) {
    return c.action === 'size' ? 'own' : undefined
  }
  const send = (text: string) => toTerminal(c.id!, text)
  if (c.action === 'attach' && c.id) {
    const waits = awaitTerminal(c.id)
    const history = await port.history
    if (!waits() || ports.get(c.id) !== port || win.isDestroyed()) {
      return
    }
    const { size } = port
    const prefix = history ? history + '\r\n'.repeat(size?.[1] ?? 24) : ''
    const as = { agent: port.agent, size }
    // After a cut it begins with the same history again.
    const own = { text: () => prefix + port.text(), redraw: port.redraw }
    openTerminal(win, c.id, own, { text: prefix, as })
    return watchTerminal(c.id, 'window', send)
  }
  if (c.action === 'size' && c.id) {
    return size(c.id, c)
  }
  if (!node || node.screen !== c.id) {
    return
  }
  if (c.action === 'slash') {
    if (!c.text?.startsWith('/') || /[\r\n]/.test(c.text)) {
      throw new Error('Enter one command.')
    }
    return port.send(c, send)
  }
  if (c.action === 'link') {
    return openLink(c.text ?? '')
  }
  if (c.action === 'paste') {
    return win.webContents.paste()
  }
  if (c.action === 'input') {
    port.send(c, send)
  }
}
export async function attachment(
  folder: string,
  path: string,
  bytes?: Uint8Array,
  name = '',
  dialect: Dialect = 'posix'
) {
  if (!path && bytes && bytes.length <= 25 * 1024 * 1024) {
    const dir = join(root, 'attachments')
    await retryFile(() => mkdir(dir, { mode: 0o700, recursive: true }))
    const ext = extname(name)
    path = join(dir, `${randomUUID()}${/^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : ''}`)
    await retryFile(() => writeFile(path, bytes, { mode: 0o600, flag: 'wx' }))
    path = providerPath(folder, path)
  } else if (windows && folder.startsWith('/')) {
    path = path
      .replace(/^([A-Za-z]):[\\/]/, (_, disk: string) => `/mnt/${disk.toLowerCase()}/`)
      .replaceAll('\\', '/')
      .replace(/^\/\/wsl(?:\.localhost|\$)\/Ubuntu\//i, '/')
  }
  return quotePath(path, dialect)
}

/** The commands a pane sends for its terminal and its clipboard. */
export const TERMINAL = 'link paste attach size input attachment slash copy menu'.split(' ')
export function termAction(c: Command, win: BrowserWindow, active: Entry, target?: Entry) {
  if (clip(c, win, openLink)) {
    return
  }
  if (c.action === 'attachment') {
    const folder =
      target?.view.folder ||
      active.view.board.nodes.find((n) => n.screen === c.id)?.folder ||
      active.view.folder
    return attachment(
      folder,
      c.text ?? '',
      c.bytes,
      c.name,
      target?.shell?.dialect ?? (windows && !folder.startsWith('/') ? 'cmd' : 'posix')
    )
  }
  if (target?.shell) {
    if (c.action === 'link' && target === active) {
      return openLink(c.text ?? '')
    }
    if (c.action === 'paste' && target === active) {
      return win.webContents.paste()
    }
    if (c.action !== 'input' || target === active) {
      target.shell.send(c)
    }
    return
  }
  return terminalCommand(
    c,
    win,
    active.view.board.nodes.find((n) => n.id === active.view.selected)
  )
}
