import { app, nativeTheme, BrowserWindow, dialog, ipcMain, Menu } from 'electron'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { serve } from './commands'
import { add, defaults, type View, type Command } from './shared'
import { makeChat, root, sessions } from './sessions'
import { measure } from './usage'
import { closeCounters } from '../main/memory/map-computer'
import { lifecycle } from './lifecycle'
import { roleFits } from '../shared/agent-map/roles'

if (!root || root !== resolve(__dirname, '../../../data')) {
  throw new Error('Use Director start.sh')
}
app.setName('Director')
app.setPath('userData', join(root, 'director'))
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  void app.whenReady().then(start)
}
function start() {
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
  view.unknownTheme = nativeTheme.themeSource === 'dark'
  view.available = (['claude', 'codex'] as const).filter(
    (k) => process.env[`ORCA_MAP_${k.toUpperCase()}`]
  )
  for (const n of view.board.nodes) {
    n.retired = false
    if (!n.archived && n.state !== 'Done') {
      n.state = 'Stopped'
      n.line = 'Session closed'
    }
    n.pending = undefined
    n.question = false
  }
  view.plan = undefined
  const hidden = process.env.ORCA_BACKGROUND_LAUNCH === '1'
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 620,
    minHeight: 540,
    title: 'Director',
    show: !hidden,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_web, _permission, cb) => cb(false))
  function update() {
    writeFileSync(
      `${state}.next`,
      JSON.stringify({
        ...view,
        available: [],
        plan: undefined,
        board: { ...view.board, nodes: view.board.nodes.map((n) => ({ ...n, pending: undefined })) }
      }),
      { mode: 0o600 }
    )
    renameSync(`${state}.next`, state)
    if (!win.isDestroyed()) {
      win.webContents.send('view', view)
    }
  }
  const host = sessions(view, update)
  const jobs = lifecycle(view, host, update)
  const server = serve(join(root, 'director.sock'), host.execute)
  const interval = setInterval(jobs.sweep, 2000)
  void measure()
  let starting = false
  async function act(c: Command) {
    const n = view.board.nodes.find((x) => x.id === c.id)
    const text = c.text?.trim() ?? ''
    switch (c.action) {
      case 'view':
        return view
      case 'sample':
        return host.sample()
      case 'folder': {
        if (view.board.nodes.length) {
          throw new Error('Finish the current run before changing folders.')
        }
        const folder = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
        if (!folder.canceled) {
          view.folder = folder.filePaths[0]
        }
        break
      }
      case 'theme':
        view.theme = text
        break
      case 'roles':
        if (c.roles && roleFits(c.roles.director) && roleFits(c.roles.manager)) {
          view.roles = c.roles
        }
        break
      case 'start': {
        if (
          !view.folder ||
          !text ||
          !c.agent ||
          !view.available.includes(c.agent) ||
          starting ||
          view.board.nodes.length
        ) {
          throw new Error('Choose a folder, available program and goal.')
        }
        starting = true
        try {
          await host.preflight()
          const director = makeChat('Director', c.agent, c.model ?? '')
          add(director, text, 'You')
          host.launch(director, text)
          view.board.nodes.push(director)
          jobs.select(director.id)
        } finally {
          starting = false
        }
        break
      }
      case 'select':
        if (n) {
          jobs.select(n.id)
        }
        return
      case 'stop':
        if (n) {
          host.close(n)
          n.state = 'Stopped'
          n.line = 'Stopped'
        }
        break
      case 'send':
        if (n && text) {
          host.say(n, text)
        }
        break
      case 'answer':
        if (n) {
          host.answer(n, text === 'yes')
        }
        break
      case 'reload':
        if (n) {
          host.reload(n)
        }
        break
      case 'optimize':
        if (view.board.nodes.length) {
          await jobs.optimize()
        }
        break
      case 'cancel':
        jobs.stop()
        break
      case 'approve':
        await jobs.approve()
        break
      case 'new': {
        if (
          view.board.nodes.some((x) => x.question || host.changing(x.id) || x.state === 'Working')
        ) {
          throw new Error('Finish or stop active work first.')
        }
        for (const node of view.board.nodes) {
          host.close(node)
        }
        writeFileSync(join(root, `run-${view.board.run}.json`), JSON.stringify(view.board), {
          mode: 0o600
        })
        view.board = { nodes: [], areas: [], run: randomUUID() }
        view.plan = undefined
        break
      }
    }
    update()
  }
  ipcMain.handle('director', async (event, c: Command) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Invalid window')
    }
    return act(c)
  })
  win.on('closed', () => {
    clearInterval(interval)
    for (const node of view.board.nodes) {
      host.close(node)
    }
    server.close()
    closeCounters()
    app.quit()
  })
  void win.loadFile(join(__dirname, 'ui/index.html'))
}
