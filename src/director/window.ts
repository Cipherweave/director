import { hiddenLaunch } from './data-root'
import { product } from './channel'
import { BrowserWindow, screen, nativeTheme } from 'electron'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { root } from './runtime'
import { failure } from './signals'
import { writeLatest } from './file-writer'
import { fitWindow, minimumWindow } from './window-bounds'
import type { Command, View } from './shared'

const mac = process.platform === 'darwin'
const virtual = new WeakMap<BrowserWindow, boolean>()
export function desktop(view: View) {
  const path = join(root, 'window.json')
  let area = screen.getPrimaryDisplay().workArea
  let preferred = {
    width: 1440,
    height: 900,
    x: area.x + Math.floor((area.width - 1440) / 2),
    y: area.y + Math.floor((area.height - 900) / 2),
    maximized: false
  }
  try {
    const rect = JSON.parse(readFileSync(path, 'utf8'))
    if (
      [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) &&
      rect.width > 0 &&
      rect.height > 0
    ) {
      preferred = { ...rect, maximized: !!rect.maximized }
      area = screen.getDisplayMatching(preferred).workArea
    }
  } catch {
    // Use the default size on first launch.
  }
  const bounds = fitWindow(preferred, area)
  const hidden = hiddenLaunch()
  const dark = view.theme === 'dark' || (view.theme !== 'light' && nativeTheme.shouldUseDarkColors)
  const win = new BrowserWindow({
    ...bounds,
    ...minimumWindow(area),
    ...(mac
      ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 14, y: 17 } }
      : { frame: false }),
    resizable: true,
    ...(process.platform === 'win32' && { thickFrame: true }),

    backgroundColor: dark ? '#0a0a0a' : '#ffffff',
    icon: join(__dirname, 'director.png'),
    title: product,
    show: !hidden,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  if (hidden) {
    virtual.set(win, preferred.maximized)
  }
  function frame() {
    if (win.isDestroyed() || process.platform !== 'win32') {
      return
    }
    const box = win.getContentBounds()
    const a = screen.getDisplayMatching(box).workArea
    const margins = win.isMaximized()
      ? [
          a.y - box.y,
          box.x + box.width - a.x - a.width,
          box.y + box.height - a.y - a.height,
          a.x - box.x
        ]
      : [0, 0, 0, 0]
    win.webContents.send('frame', margins.map((n) => `${Math.max(0, n)}px`).join(' '))
  }
  win.webContents.on('did-finish-load', frame)
  win.on('resize', frame).on('move', frame)
  if (preferred.maximized && !hidden) {
    win.maximize()
  }
  let timer: ReturnType<typeof setTimeout>
  function persist() {
    clearTimeout(timer)
    if (win.isDestroyed() || win.isMinimized()) {
      return
    }
    void writeLatest(
      path,
      JSON.stringify({
        ...win.getNormalBounds(),
        maximized: virtual.get(win) ?? win.isMaximized()
      })
    ).catch((error: unknown) => failure('save window', error, 'window'))
  }
  function moved() {
    clearTimeout(timer)
    timer = setTimeout(persist, 180)
  }
  win.on('resize', moved).on('move', moved).on('close', persist)
  function maximized() {
    moved()
    frame()
    win.webContents.send('maximized', win.isMaximized())
  }
  function fit() {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) {
      return
    }
    const current = win.getBounds()
    const work = screen.getDisplayMatching(current).workArea
    const { minWidth, minHeight } = minimumWindow(work)
    win.setMinimumSize(minWidth, minHeight)
    if (!win.isMaximized()) {
      const next = fitWindow(current, work)
      if (
        Object.keys(next).some(
          (key) => next[key as keyof typeof next] !== current[key as keyof typeof next]
        )
      ) {
        win.setBounds(next)
      }
    }
  }
  win.on('maximize', maximized).on('unmaximize', () => {
    fit()
    maximized()
  })
  if (mac) {
    const full = () => win.webContents.send('full', win.isFullScreen())
    win.on('enter-full-screen', full).on('leave-full-screen', full)
    win.webContents.on('did-finish-load', full)
  }
  screen.on('display-metrics-changed', fit).on('display-removed', fit)
  win.once('closed', () => {
    screen.off('display-metrics-changed', fit).off('display-removed', fit)
  })
  return win
}

const resizing = new WeakMap<
  BrowserWindow,
  { edge: string; x: number; y: number; box: Electron.Rectangle }
>()
function resize(win: BrowserWindow, c: Command) {
  if (c.text === 'end' || win.isMaximized() || win.isFullScreen()) {
    resizing.delete(win)
    return
  }
  if (!Number.isSafeInteger(c.x) || !Number.isSafeInteger(c.y)) {
    return
  }
  const x = c.x!,
    y = c.y!
  if (c.text === 'begin') {
    if (c.edge && /^(n|s|e|w|nw|ne|sw|se)$/.test(c.edge)) {
      resizing.set(win, { edge: c.edge, x, y, box: win.getBounds() })
    }
    return
  }
  const start = resizing.get(win)
  if (!start) {
    return
  }
  const dx = x - start.x,
    dy = y - start.y
  const { edge, box } = start
  const [minW, minH] = win.getMinimumSize()
  const width = Math.max(minW, box.width + (edge.includes('w') ? -dx : edge.includes('e') ? dx : 0))
  const height = Math.max(
    minH,
    box.height + (edge.includes('n') ? -dy : edge.includes('s') ? dy : 0)
  )
  const left = box.x + (edge.includes('w') ? box.width - width : 0)
  const top = box.y + (edge.includes('n') ? box.height - height : 0)
  if (width <= 32768 && height <= 32768) {
    win.setBounds({ x: left, y: top, width, height })
  }
}
export function windowAction(win: BrowserWindow, c: Command) {
  if (virtual.has(win) && c.text !== 'close') {
    if (c.text === 'maximize') {
      virtual.set(win, !virtual.get(win))
      win.webContents.send('maximized', virtual.get(win))
      win.emit('resize')
    }
    return !!virtual.get(win)
  }
  if (c.text === 'begin' || c.text === 'resize' || c.text === 'end') {
    resize(win, c)
  }
  if (c.text === 'close') {
    win.close()
  }
  if (c.text === 'minimize') {
    win.minimize()
  }
  if (c.text === 'maximize') {
    if (win.isMaximized()) {
      win.unmaximize()
    } else {
      win.maximize()
    }
  }
  return !win.isDestroyed() && win.isMaximized()
}
