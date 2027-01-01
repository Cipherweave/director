import { startedFree } from './own-start'
import { watchStarts } from './slow-start'
import { jobs } from './job-marks'
import { operation, watchStalls, windowState } from './stall-watch'
import { audit, configureSignals, critical, failure } from './signals'
import { watchWindow } from './window-watch'
import { watchMemory } from './window-memory'
import { leaveTerminal } from './terminal-feed'
import { product, slug } from './channel'
import { app, nativeTheme, ipcMain, Menu } from 'electron'
import { macMenu } from './mac-menu'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { signal } from './program-events'
import { tellsStep } from './hook-channel'
import { serve } from './commands'
import { defaults, type View, type Command } from './shared'
import { root } from './sessions'
import { firstStart } from './setup'
import { workspace } from './workspace'
import { keepCrashes, openSaved, watchEnd } from './app-end'
import { remoteDeck } from './remote-deck'

import { measure } from './usage'
import { startKeeperReader, stopKeeperReader } from '../main/memory/keeper-reader'
import { closeCounters } from '../main/memory/map-computer'

import { bin, cli, initialize, openSocketAddress, portable, socket } from './runtime'
import { setRelayHandler, type Execute } from './hook-relay'

import { desktop, windowAction } from './window'
import { withShortSocketTemp } from './socket-path'

// Before anything else: the copy that takes over gets everything as it was given to this one.
process.on('uncaughtExceptionMonitor', (error, origin) =>
  critical(
    origin === 'unhandledRejection' ? 'main rejection' : 'main exception',
    'main',
    error,
    true
  )
)
const leaving = startedFree()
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
if (leaving) {
  app.exit(0)
} else if (!withShortSocketTemp(() => app.requestSingleInstanceLock())) {
  app.quit()
} else {
  keepCrashes()
  void app.whenReady().then(start)
}
async function start() {
  startKeeperReader(portable ? cli : join(bin, 'shell-host'))
  app.once('will-quit', stopKeeperReader)
  if (process.platform === 'linux' && !process.env.XDG_CURRENT_DESKTOP && !process.env.GTK_THEME) {
    nativeTheme.themeSource = 'dark'
  }
  Menu.setApplicationMenu(process.platform === 'darwin' ? macMenu() : null)
  watchStarts()
  const stalls = watchStalls(join(root, 'signals.log'), { jobs })
  const state = join(root, 'director.json')
  const saved = openSaved(state)
  const view: View = saved ?? {
    board: { nodes: [], areas: [], run: randomUUID() },
    folder: '',
    available: [],
    roles: defaults,
    theme: 'system'
  }
  firstStart(view, !saved)
  const life = watchEnd(view)
  configureSignals(view.settings)
  view.unknownTheme = nativeTheme.themeSource === 'dark'
  const win = desktop(view)
  watchWindow(win.webContents, audit)
  windowState(win.isMinimized() ? 'minimised' : 'open')
  win.on('minimize', () => windowState('minimised'))
  win.on('restore', () => windowState('open'))
  watchMemory(win.webContents, audit)
  let exiting = false
  app.on('window-all-closed', () => {})
  app.on('before-quit', (event) => {
    if (!exiting) {
      event.preventDefault()
      if (!win.isDestroyed()) {
        win.close()
      }
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_web, _permission, cb) => cb(false))
  const deck = remoteDeck(win)
  const desk = workspace(view, state, win, deck)
  deck.bind(desk)
  life.follow(win, () => desk.list.map((e) => e.view), desk.save)
  const releaseSocket = openSocketAddress()
  const execute: Execute = async (args, token) => {
    if (args[0] === '--director-hook') {
      if (args[2] === 'finish') {
        let answer: unknown
        try {
          answer = await desk.execute(args, token)
        } finally {
          if (!answer && tellsStep(args[1], args[2])) signal(token, args[1])
        }
        return answer
      }
      if (tellsStep(args[1], args[2])) signal(token, args[1])
      if (args[2] !== 'rows') {
        return
      }
    }
    return desk.execute(args, token)
  }
  const server = serve(socket, execute)
  // Chats in Ubuntu send the same calls through their program's owner (hook-relay.ts).
  setRelayHandler(execute)
  server.once('close', releaseSocket)
  void measure().catch(() => undefined)
  ipcMain.on('director-window-fault', (event, kind: unknown) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
    if (!life.isClosing() && (kind === 'window error' || kind === 'window rejection')) {
      critical(kind, 'main')
    }
  })
  // By itself the window's storage reaches the drive up to 40 seconds late: too late when it is killed.
  ipcMain.on('director-window-keep', (event) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return
    win.webContents.session.flushStorageData()
  })
  const loadWindow = () =>
    void win.loadFile(join(__dirname, 'ui/index.html')).catch((error: unknown) => {
      if (!win.isDestroyed() && !life.isClosing()) critical('window load', 'main', error)
    })
  ipcMain.handle('director', async (event, c: Command) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Invalid window')
    }
    if (c.action === 'window') {
      if (c.text === 'close') {
        life.closing('button')
      }
      return operation('window call', () => windowAction(win, c))
    }
    try {
      return await deck.act(c)
    } catch (error) {
      failure(c.action, error, 'main', c.action !== 'send')
      throw error
    }
  })
  process.once('SIGTERM', () => (life.closing('asked'), win.destroy()))
  process.once('SIGINT', () => (life.closing('asked'), win.destroy()))
  win.on('closed', async () => {
    stopKeeperReader()
    stalls()
    deck.stop()
    await desk.stop()
    await life.closing('window')
    server.close()
    closeCounters()
    exiting = true
    app.quit()
  })
  let lastCrash = 0
  win.webContents.on('render-process-gone', () => {
    leaveTerminal()
    // At once; one that ends again right away gets ten seconds in between, but never stays empty.
    const rest = Math.min(10000, Math.max(0, lastCrash + 10000 - Date.now()))
    lastCrash = Date.now() + rest
    setTimeout(() => {
      if (!win.isDestroyed()) {
        loadWindow()
      }
    }, rest)
  })
  loadWindow()
}
