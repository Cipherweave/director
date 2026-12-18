import { app, clipboard, nativeTheme, ipcMain, Menu } from 'electron'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { realpathSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { serve } from './commands'
import { add, installation, defaults, type View, type Command } from './shared'
import { makeChat, root, sessions } from './sessions'
import { catalog, validateModel } from './catalog'
import { checkStart } from './capacity'
import { currentLimits, measure } from './usage'
import { closeCounters } from '../main/memory/map-computer'
import { lifecycle } from './lifecycle'
import { roleFits } from '../shared/agent-map/roles'
import { restore, chooseFolder, about } from './setup'
import { initialize, discover, socket, portable } from './runtime'

import { desktop, windowAction } from './window'
import { runs, save, switchRun } from './runs'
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
  app.setDesktopName('director.desktop')
}
app.setName('Director')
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
  const ready = restore(view)
  view.unknownTheme = nativeTheme.themeSource === 'dark'
  const checking = !portable && process.argv.includes('--director-live-check')
  if (checking && !view.folder && !view.board.nodes.length) {
    view.folder = realpathSync(join(root, 'workspace'))
  }
  const win = desktop(view)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.webContents.session.setPermissionRequestHandler((_web, _permission, cb) => cb(false))
  function update() {
    for (const n of view.board.nodes) {
      if (n.kept) {
        n.background = host.team.count(n)
      }
    }
    save(state, view)
    if (!win.isDestroyed()) {
      win.webContents.send('view', { ...view, windowsLeft: currentLimits() })
    }
  }
  let previewTimer: ReturnType<typeof setTimeout> | undefined
  const host = sessions(view, update, () => {
    previewTimer ??= setTimeout(() => {
      previewTimer = undefined
      if (!win.isDestroyed()) {
        win.webContents.send('view', { ...view, windowsLeft: currentLimits() })
      }
    }, 40)
  })
  void ready.then(host.limits.refresh)
  const jobs = lifecycle(view, host, update)
  const server = serve(socket, host.execute)
  const interval = setInterval(() => {
    void ready.then(jobs.sweep)
  }, 2000)
  void measure().catch(() => undefined)
  let switching = false
  let starting = false
  async function act(c: Command) {
    if (c.action === 'window') {
      return windowAction(win, c)
    }
    await ready
    if (switching) {
      throw new Error('Opening run.')
    }
    const n = view.board.nodes.find((x) => x.id === c.id)
    const text = c.text?.trim() ?? ''
    if ((n?.closing || n?.removed) && c.action !== 'select') {
      throw new Error('Closing this Manager.')
    }
    if ((c.action === 'start' || c.action === 'manager') && c.agent && c.model) {
      await validateModel(view, c.agent, c.model)
    }
    switch (c.action) {
      case 'models':
        return c.agent ? catalog(view, c.agent) : []
      case 'limits':
        if (c.agent) {
          return host.limits.request(c.agent)
        }
        return
      case 'install':
        if (c.agent) {
          await clipboard.writeText(installation(view)[c.agent])
        }
        return
      case 'manager': {
        await host.preflight()
        return host.team.start(view.board.nodes[0], c)
      }
      case 'remove':
        if (n) {
          return host.team.remove(n)
        }
        return
      case 'view':
        return { ...view, windowsLeft: currentLimits() }
      case 'sample': {
        const data = await host.sample()
        if (checking) {
          const { at, windows, wsl, memory, disk, gpu, cpu } = data
          writeFileSync(
            join(root, 'counters.json'),
            JSON.stringify({ at, windows, wsl, memory, disk, gpu, cpu }),
            { mode: 0o600 }
          )
        }
        return data
      }
      case 'folder':
        await chooseFolder(view, win, text)
        break
      case 'about':
        return about()
      case 'connect':
        if (view.board.nodes.length || starting) {
          throw new Error('Start a new run first.')
        }
        await discover({ ...view, folder: '' }, text ? text === 'ubuntu' : !!view.wsl).then(
          (next) => Object.assign(view, next)
        )
        view.folder = ''
        view.error = undefined
        break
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
          const sample = await checkStart(c.force)
          await host.preflight()
          const director = makeChat('Director', c.agent, c.model ?? '')
          director.effort = c.effort
          add(director, text, 'You')
          if (!sample?.memory) {
            add(director, 'Started without a memory reading.', 'Director app')
          }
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
        break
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
      case 'continue':
      case 'continueAll': {
        const pending = view.board.nodes.filter(
          (x) => x.state === 'Paused' && !x.archived && (c.action === 'continueAll' || x === n)
        )
        if (pending.length) {
          await host.preflight()
          for (const x of pending) {
            if (x.state === 'Paused' && view.board.nodes.includes(x)) {
              host.say(
                x,
                'Continue the work interrupted when Director closed. Check current progress before repeating any step.'
              )
            }
          }
        }
        return
      }
      case 'runs':
        return runs(view)
      case 'openRun':
      case 'new': {
        if (
          starting ||
          view.board.nodes.some(
            (x) => x.closing || host.changing(x.id) || x.question || x.state === 'Working'
          )
        ) {
          throw new Error('Finish or stop active work first.')
        }
        switching = true
        try {
          const previous = view.board.nodes
          if (!(await switchRun(view, win, c.action === 'openRun' ? text : undefined))) {
            return
          }
          for (const node of previous) {
            host.close(node)
          }
          jobs.select(view.selected ?? '')
        } finally {
          switching = false
        }
        break
      }
    }
    if (['connect', 'folder', 'new', 'openRun'].includes(c.action)) {
      host.limits.refresh()
    }
    update()
  }
  ipcMain.handle('director', async (event, c: Command) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Invalid window')
    }
    return act(c)
  })
  process.once('SIGTERM', () => win.destroy())
  process.once('SIGINT', () => win.destroy())
  win.on('closed', () => {
    host.limits.stop()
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
