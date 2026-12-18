import { quotePath, type Dialect } from './quote'
import type { Entry } from './workspace'
import type { BrowserWindow } from 'electron'
import type { Command, Chat } from './shared'
import { openLink } from './terminal'
import { providerPath, windows } from './runtime'
import { join, extname } from 'node:path'
import { root } from './runtime'
import { writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

type Send = (c: Command, send: (data: string) => void) => void
const ports = new Map<string, Send>()
export function programPort(key: string, send: Send) {
  ports.set(key, send)
  return () => ports.delete(key)
}
export function terminalCommand(c: Command, win: BrowserWindow, node?: Chat) {
  const port = ports.get(c.id ?? '')
  if (!port) {
    return
  }
  const send = (text: string) => {
    if (!win.isDestroyed()) {
      win.webContents.send('terminal', c.id, text)
    }
  }
  if (c.action === 'size' || c.action === 'attach') {
    return port(c, send)
  }
  if (!node || node.screen !== c.id) {
    return
  }
  if (c.action === 'slash') {
    if (!c.text?.startsWith('/') || /[\r\n]/.test(c.text)) {
      throw new Error('Enter one command.')
    }
    return port(c, send)
  }
  if (c.action === 'link') {
    return openLink(c.text ?? '')
  }
  if (c.action === 'paste') {
    return win.webContents.paste()
  }
  if (c.action === 'input') {
    port(c, send)
  }
}
export function attachment(
  folder: string,
  path: string,
  bytes?: Uint8Array,
  name = '',
  dialect: Dialect = 'posix'
) {
  if (!path && bytes && bytes.length <= 25 * 1024 * 1024) {
    const dir = join(root, 'attachments')
    mkdirSync(dir, { mode: 0o700, recursive: true })
    const ext = extname(name)
    path = join(dir, `${randomUUID()}${/^\.[a-z0-9]{1,12}$/i.test(ext) ? ext : ''}`)
    writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' })
    path = providerPath(folder, path)
  } else if (windows && folder.startsWith('/')) {
    path = path
      .replace(/^([A-Za-z]):[\\/]/, (_, disk: string) => `/mnt/${disk.toLowerCase()}/`)
      .replaceAll('\\', '/')
      .replace(/^\/\/wsl(?:\.localhost|\$)\/Ubuntu\//i, '/')
  }
  return quotePath(path, dialect)
}

export function termAction(c: Command, win: BrowserWindow, active: Entry, target?: Entry) {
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
