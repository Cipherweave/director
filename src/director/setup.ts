import { app, dialog, type BrowserWindow } from 'electron'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import {
  discover,
  terminalHome,
  windows,
  internalFolder,
  guestHome,
  root,
  portable
} from './runtime'
import { migrateRoles } from '../shared/agent-map/roles'
import { ubuntuShare } from './ubuntu'
import { dev, slug } from './channel'
import { effortFor, type View } from './shared'

type Saved = View & { others?: View[]; order?: string[] }

function unused(v: View) {
  return (
    !v.board.areas.length &&
    (!v.board.nodes.length ||
      (v.draft &&
        v.board.nodes.length === 1 &&
        !v.board.nodes[0].conversation &&
        !v.board.nodes[0].messages.length))
  )
}

export function firstStart(view: Saved, fresh: boolean) {
  if (!fresh) {
    if (
      !internalFolder(view.folder) ||
      ![view, ...(view.others ?? [])].every((v) => unused(v) && internalFolder(v.folder))
    ) {
      return
    }
    view.board.nodes = []
    view.others = []
    view.terminal = false
    view.active = undefined
    view.selected = undefined
    view.order = undefined
    view.recent = []
    view.folder = ''
  }
  if (/director-check=[0-9a-f]{32}$/.test(root) || process.argv.includes('--director-live-check')) {
    return
  }
  const other = dev ? 'Director' : 'Director Dev'
  const sibling = dev ? 'director' : 'director-dev'
  const dirs = windows
    ? [other]
    : [
        sibling + (portable ? '-appimage' : ''),
        slug + (portable ? '' : '-appimage'),
        sibling + (portable ? '' : '-appimage')
      ]
  const base = windows ? process.env.LOCALAPPDATA! : join(terminalHome, '.local/share')
  if (!portable && relative(join(base, slug, 'data'), root)) {
    return
  }
  for (const dir of dirs) {
    try {
      const file = join(base, dir, 'data/director.json')
      if (!lstatSync(file).isFile() || relative(file, realpathSync(file))) {
        continue
      }
      const source: Saved = JSON.parse(readFileSync(file, 'utf8'))
      const tab = [source, ...(source.others ?? [])].find(
        (v) => v.folder && !internalFolder(v.folder) && !v.terminal
      )
      const folder =
        tab?.folder ||
        source.settings?.director?.folder ||
        source.recent?.find((f) => !internalFolder(f))
      const wsl = windows && !!(tab ?? source).wsl
      if (!folder || internalFolder(folder) || [...folder].some((c) => c.charCodeAt(0) < 32)) {
        continue
      }
      if (
        wsl
          ? !/^\/(?!\/)/.test(folder)
          : !isAbsolute(folder) ||
            (windows && !/^[a-z]:[\\/]/i.test(folder)) ||
            !statSync(folder).isDirectory() ||
            internalFolder(realpathSync(folder))
      ) {
        continue
      }
      const pref =
        tab?.board.nodes[0] ?? tab?.preference ?? source.preference ?? source.settings?.director
      if (pref?.agent === 'claude' || pref?.agent === 'codex') {
        const model = pref.model ?? ''
        if (!model || /^[a-z0-9][a-z0-9._:/[\]-]{0,95}$/i.test(model)) {
          view.preference = {
            agent: pref.agent,
            model,
            effort: effortFor(model, pref.agent, pref.effort)
          }
        }
      }
      view.wsl = wsl
      view.folder = folder
      if (['light', 'dark', 'system'].includes(source.theme)) {
        view.theme = source.theme
      }
      const name = dir.toLowerCase().includes('dev') ? 'Director Dev' : 'Director'
      const mode = windows ? (wsl ? 'Ubuntu' : 'Windows') : 'Linux'
      view.setupNotice = `Set up like your ${name}: ${mode}, ${basename(folder) || folder}`
      return
    } catch {
      // Try the earlier install if this channel has no usable profile.
    }
  }
}

export async function restore(view: View) {
  if (internalFolder(view.folder) && unused(view)) {
    view.folder = ''
    view.selected = undefined
    view.board.nodes = []
  }
  view.roles = migrateRoles(view.roles)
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
    if (!view.board.nodes.length) {
      view.folder = ''
      view.setupNotice = undefined
    }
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
      if (n.observed) {
        n.archived = true
        continue
      }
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
      defaultPath: view.wsl ? ubuntuShare(guestHome() ?? '/home') : undefined
    })
    if (result.canceled) {
      return
    }
    path = result.filePaths[0]
  }
  if (internalFolder(path)) {
    throw new Error('Choose a project folder outside Director.')
  }
  if (view.wsl) {
    const next = await discover({ ...view, folder: path }, true)
    if (internalFolder(next.folder)) {
      throw new Error('Choose a project folder outside Director.')
    }
    Object.assign(view, next)
    return
  }
  try {
    if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('Enter an existing absolute folder path.')
    }
    const folder = realpathSync(resolve(path))
    if (internalFolder(folder)) {
      throw new Error('Internal folder')
    }
    view.folder = folder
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
