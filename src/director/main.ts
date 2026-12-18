import { configureSignals } from './signals'
import { product, slug } from './channel'
import { app, nativeTheme, ipcMain, Menu } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realpathSync, existsSync, readFileSync } from 'node:fs'
import { signal } from './program-events'
import { serve } from './commands'
import { defaults, type View, type Command } from './shared'
import { root } from './sessions'
import { workspace } from './workspace'

import { measure } from './usage'
import { closeCounters } from '../main/memory/map-computer'

import { initialize, socket, portable } from './runtime'

import { desktop, windowAction } from './window'

initialize()
if (process.platform === 'win32') {
  const previous = app.commandLine.getSwitchValue('disable-features')
  app.commandLine.appendSwitch(
    'disable-features',
    [previous, 'CalculateNativeWinOcclusion'].filter(Boolean).join(',')
  )
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
}
if (process.platform === 'linux') {
  app.setDesktopName(`${slug}.desktop`)
  app.commandLine.appendSwitch('class', slug)
}
app.setName(product)
if (process.platform === 'win32') {
  app.setAppUserModelId(`io.github.cipherweave.${slug}`)
}
app.setPath('userData', join(root, 'director'))
app.setPath('sessionData', join(root, 'director'))
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void app.whenReady().then(start)
}
async function start() {
  if (process.platform === 'linux' && !process.env.XDG_CURRENT_DESKTOP && !process.env.GTK_THEME) {
    nativeTheme.themeSource = 'dark'
  }
  Menu.setApplicationMenu(null)
  const state = join(root, 'director.json')
  const view: View = existsSync(state)
    ? JSON.parse(readFileSync(state, 'utf8'))
    : {
        board: { nodes: [], areas: [], run: randomUUID() },
        folder: '',
        roles: defaults,
        theme: 'system'
      }
  configureSignals(view.settings)
  view.unknownTheme = nativeTheme.themeSource === 'dark'
  if (
    !portable &&
    process.argv.includes('--director-live-check') &&
    !view.folder &&
    !view.board.nodes.length
  ) {
    view.folder = realpathSync(join(root, 'workspace'))
  }
  const win = desktop(view)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_web, _permission, cb) => cb(false))
  const desk = workspace(view, state, win)
  const server = serve(socket, (args, token) =>
    args[0] === '--director-hook' ? signal(token, args[1]) : desk.execute(args, token)
  )
  void measure().catch(() => undefined)
  ipcMain.handle('director', async (event, c: Command) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Invalid window')
    }
    if (c.action === 'window') {
      return windowAction(win, c)
    }
    return desk.act(c)
  })
  process.once('SIGTERM', () => win.destroy())
  process.once('SIGINT', () => win.destroy())
  win.on('closed', () => {
    desk.stop()
    server.close()
    closeCounters()
    app.quit()
  })
  let lastCrash = 0
  win.webContents.on('render-process-gone', () => {
    if (!win.isDestroyed() && Date.now() - lastCrash > 10000) {
      lastCrash = Date.now()
      void win.loadFile(join(__dirname, 'ui/index.html'))
    }
  })
  void win.loadFile(join(__dirname, 'ui/index.html'))
}
