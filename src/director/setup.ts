import { app, dialog, type BrowserWindow } from 'electron'
import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { discover, terminalHome, windows, pickerHome, guestHome, root } from './runtime'
import { defaultRoles, migrateRoles } from '../shared/agent-map/roles'
import { defaults, type View } from './shared'

export async function initialFolder(view: View, win: BrowserWindow) {
  if (!view.folder && view.available.length && !view.board.nodes.length && !view.terminal) {
    const path = join(root, 'workspace')
    mkdirSync(path, { recursive: true, mode: 0o700 })
    await chooseFolder(view, win, path)
  }
}
export async function restore(view: View) {
  view.roles = migrateRoles(view.roles)
  for (const k of ['director','manager'] as const) {
    if (view.roles[k] === defaultRoles[k]) {
      view.roles[k] = defaults[k]
    }
  }
  view.version = app.getVersion()
  view.windows = windows
  view.available = []
  view.error = undefined
  if (
    windows &&
    (process.env.ORCA_BACKGROUND_LAUNCH === '1' ||
      process.argv.includes('--director-mouse-check')) &&
    process.argv.includes('--director-header-check') &&
    /director-check=[0-9a-f]{32}$/.test(root)
  ) {
    return
  }
  try {
    const auto = windows && view.wsl === undefined && !view.folder && !view.board.nodes.length
    await discover(view, view.wsl)
    if (auto && !view.available.length) {
      const candidate = await discover({ ...view }, true).catch(() => undefined)
      if (candidate?.available.length) {
        Object.assign(view, candidate)
      } else {
        await discover(view, false)
      }
    }
  } catch {
    view.error = 'Check that Ubuntu can access this folder.'
  }
  for (const n of view.board.nodes) {
    n.retired = false
    n.closing = false
    n.tasks = 0
    n.background = 0
    n.restored = true
    if (n.kept && !n.removed) {
      const note =
        'Previous background processes ended when the session closed. Check before restarting them.'
      if (!n.notes?.includes(note)) {
        ;(n.notes ??= []).push(note)
      }
    }
    if (!n.archived) {
      if (n.helper) {
        n.state = 'Done'
        n.line = 'Check ended'
      } else if (n.interactive) {
        n.state = 'Paused'
        n.line = 'Open Terminal to continue'
        n.screen = undefined
        n.ready = false
      } else if (n.question || ['Working', 'Waiting for you', 'Starting'].includes(n.state)) {
        n.state = 'Paused'
        n.line = 'Closed while working'
      } else if (n.state === 'Stopped' && n.line === 'Session closed') {
        n.state = 'Idle'
        n.line = 'Ready'
      }
    }
    n.pending = undefined
    n.question = false
  }
  view.selected =
    view.board.nodes.find((n) => n.id === view.selected && !n.archived && !n.removed)?.id ??
    view.board.nodes[0]?.id
  view.plan = undefined
}

export async function chooseFolder(view: View, win: BrowserWindow, text: string) {
  if (view.board.nodes.length && !view.draft) {
    throw new Error('Finish the current run before changing folders.')
  }
  let path = text.startsWith('~/')
    ? view.wsl
      ? `${guestHome() ?? ''}/${text.slice(2)}`
      : join(terminalHome, text.slice(2))
    : text
  if (!path) {
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
      defaultPath: view.wsl ? pickerHome() : undefined
    })
    if (result.canceled) {
      return
    }
    path = result.filePaths[0]
  }
  if (view.wsl) {
    const next = await discover({ ...view, folder: path }, true)
    Object.assign(view, next)
    return
  }
  try {
    if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('Enter an existing absolute folder path.')
    }
    view.folder = realpathSync(resolve(path))
  } catch {
    throw new Error('Enter the full path to an existing folder.')
  }
}

export function newer(current: string, tag: string) {
  if (!/^v?\d+\.\d+\.\d+$/.test(tag)) {
    return false
  }
  const old = current.split('.').map(Number)
  const parts = tag.replace(/^v/, '').split('.').map(Number)
  const diff = parts.findIndex((n, i) => old[i] !== n)
  return diff !== -1 && parts[diff] > old[diff]
}
export async function about() {
  try {
    const r = await fetch('https://api.github.com/repos/Cipherweave/director/releases/latest', {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(5500),
      headers: { 'User-Agent': 'Director' }
    })
    if (r.ok) {
      const body = (await r.json()) as { tag_name: string }
      return newer(app.getVersion(), body.tag_name)
        ? 'A newer version is available'
        : 'No newer release found.'
    }
  } catch {
    // Offline or private repository.
  }
  return 'Could not check releases.'
}
