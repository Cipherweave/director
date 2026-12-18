import { BrowserWindow, screen, nativeTheme } from 'electron'
import { join } from 'node:path'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { root } from './runtime'
import type { View } from './shared'

export function desktop(view: View) {
  const path = join(root, 'window.json')
  const saved = { width: 1440, height: 900, maximized: false }
  try {
    const rect = JSON.parse(readFileSync(path, 'utf8'))
    if (
      [rect.x, rect.y, rect.width, rect.height].every(Number.isInteger) &&
      rect.width >= 620 &&
      rect.height >= 540 &&
      screen
        .getAllDisplays()
        .some(
          ({ workArea: b }) =>
            rect.x + rect.width > b.x + 120 &&
            rect.x < b.x + b.width - 120 &&
            rect.y >= b.y - 12 &&
            rect.y < b.y + b.height - 64
        )
    ) {
      Object.assign(saved, {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        maximized: !!rect.maximized
      })
    }
  } catch {
    // Use the default size on first launch.
  }
  const hidden = process.env.ORCA_BACKGROUND_LAUNCH === '1'
  const dark = view.theme === 'dark' || (view.theme !== 'light' && nativeTheme.shouldUseDarkColors)
  const win = new BrowserWindow({
    ...saved,
    minWidth: 620,
    minHeight: 540,
    frame: false,
    backgroundColor: dark ? '#0a0a0a' : '#ffffff',
    icon: join(__dirname, 'director.png'),
    title: 'Director',
    show: !hidden,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  if (saved.maximized && !hidden) {
    win.maximize()
  }
  let timer: ReturnType<typeof setTimeout>
  function persist() {
    clearTimeout(timer)
    if (win.isDestroyed() || win.isMinimized()) {
      return
    }
    writeFileSync(
      `${path}.next`,
      JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }),
      { mode: 0o600 }
    )
    renameSync(`${path}.next`, path)
  }
  function moved() {
    clearTimeout(timer)
    timer = setTimeout(persist, 180)
  }
  win.on('resize', moved).on('move', moved).on('close', persist)
  function maximized() {
    moved()
    win.webContents.send('maximized', win.isMaximized())
  }
  win.on('maximize', maximized).on('unmaximize', maximized)
  return win
}

export function windowAction(win: BrowserWindow, c: { text?: string }) {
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
