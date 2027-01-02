import { startChecklistInbox } from './checklist-messages'
import { operation } from './stall-watch'
import { app, dialog, type BrowserWindow } from 'electron'
import { commandsAtClose, commandsEnded, cutOff } from './fact-line'
import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import {
  discover,
  terminalHome,
  roleText,
  windows,
  mac,
  internalFolder,
  guestHome,
  root,
  portable
} from './runtime'
import { migrateRoles, roleFor } from '../shared/agent-map/roles'
import { ubuntuShare } from './ubuntu'
import { ubuntuInstalled } from './first-run'
import { dev, slug } from './channel'
import { dataBase, hiddenLaunch } from './data-root'
import { sinceReload } from './worktime'
import { restoreItemWork } from './item-state'
import { inTerminal } from './preferences'
import { intoTerminal } from './resume'
import { add, effortFor, tell, type View } from './shared'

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
  const dirs =
    windows || mac
      ? [other]
      : [
          sibling + (portable ? '-appimage' : ''),
          slug + (portable ? '' : '-appimage'),
          sibling + (portable ? '' : '-appimage')
        ]
  const base = dataBase({ windows, mac, env: process.env, home: terminalHome })
  if (!portable && relative(join(base, slug, 'data'), root)) {
    return
  }
  for (const dir of dirs) {
    try {
      const file = join(base, dir, 'data/director.json')
      if (!lstatSync(file).isFile() || relative(file, realpathSync(file))) {
        continue
      }
      const text = operation('state read', () => readFileSync(file, 'utf8'))
      const source: Saved = operation('state parse', () => JSON.parse(text))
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
            exact: pref.exact,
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
      const mode = windows ? (wsl ? 'Ubuntu' : 'Windows') : mac ? 'Mac' : 'Linux'
      view.setupNotice = `Set up like your ${name}: ${mode}, ${basename(folder) || folder}`
      return
    } catch {
      // Try the earlier install if this channel has no usable profile.
    }
  }
}

export async function restore(view: View) {
  rest(view)
  await find(view)
}

/** Earlier versions carried messages, notes and timers themselves. What still waits is shown, not sent. */
function withoutPost(n: View['board']['nodes'][number]) {
  const old = n as typeof n & Record<string, unknown>
  const mine = n.queued?.filter((q) => q.from === 'You')
  for (const q of n.queued ?? []) {
    if (q.from !== 'You' && q.from !== 'Director app') {
      add(n, q.text, q.from)
      tell(
        n,
        'This message had not arrived before the app closed. Send it again if it is still needed.'
      )
    }
  }
  // After a start of the app nothing is typed into a terminal: the person sends it, or drops it.
  n.queued = mine?.length
    ? mine.map(({ text, from, at, files, stays = 'unsent' }) => ({ text, from, at, files, stays }))
    : undefined
  n.unread = undefined
  for (const key of 'post mail lying undelivered news reminder wake cutOff stepsCut stepEnds stepsKnown'.split(
    ' '
  )) {
    delete old[key]
  }
}

const NOT_STARTED = 'Not started before the app closed'
/** What was saved, as it stands while no program runs. Nothing here waits. */
export function rest(view: View) {
  if (internalFolder(view.folder) && unused(view)) {
    view.folder = ''
    view.selected = undefined
    view.board.nodes = []
  }
  view.available = []
  const commands = commandsAtClose(view.board)
  for (const n of view.board.nodes) {
    startChecklistInbox(n)
    if (n.parent && !n.observed && view.settings && inTerminal(view.settings)) {
      intoTerminal(n)
    }
  }
  for (const n of view.board.nodes) {
    if (n.retired || n.removed || (n.parent && !n.kept && n.state === 'Done')) {
      n.archived = true
      if (n.kept) {
        n.removed = true
        n.kept = false
      }
      n.deferred = n.first = n.outgoing = undefined
    }
    withoutPost(n)
    sinceReload(n)
    if (n.kept && !n.removed && !n.archived) {
      n.away = undefined
      if (n.state === 'Done') {
        n.state = 'Idle'
      }
    }
    n.retired = false
    n.closing = false
    n.tasks = 0
    n.background = 0
    n.restored = true
    n.keeper = undefined
    n.manualStart = undefined
    // Saved wait entries are assignments the owner can open explicitly.
    if (!n.archived && n.task?.waits && (n.deferred || n.task.wish)) {
      if (!n.deferred && n.task.wish) {
        const { spec, text, from } = n.task.wish
        const role = n.interactive ? roleText(roleFor(view.roles, n), n.folder || view.folder) : ''
        const words = [role, spec].filter(Boolean).join('\n\n')
        n.deferred = { text: words, returning: false, files: [] }
        if (n.interactive) {
          n.first = { text: words, at: n.start }
          n.outgoing = { text, from, words, at: n.start }
        }
      }
      n.task.waits = undefined
    }
    // Until 1.2 a manager that reported got a task like a helper. It has rows, no task.
    if (n.kept) {
      n.task = undefined
    }
    // An order that never went in starts nothing by itself: the person continues this agent.
    const order = n.deferred?.text || n.deferred?.files.length || n.task?.waits
    if (!n.archived && order) {
      n.held = true
    }
    if (!n.archived) {
      if (n.observed) {
        n.archived = true
        continue
      }
      if (n.helper) {
        n.state = 'Done'
        n.line = 'Check ended'
      } else if (n.task?.waits) {
        n.state = n.held ? 'Paused' : 'Starting'
      } else if (n.interactive || n.deferred) {
        const names = commands.get(n.id)
        if (
          names &&
          ['Idle', 'Working'].includes(n.state) &&
          !n.held &&
          !n.broken &&
          !n.escaped &&
          !n.cut &&
          !n.question &&
          n.conversation &&
          /^[a-z0-9][a-z0-9_-]{0,180}$/i.test(n.conversation)
        ) {
          commandsEnded(n, names)
        }
        n.cut ||= cutOff(n, n.state === 'Working')
        n.state = 'Paused'
        n.line = ''
        n.screen = undefined
        n.ready = false
      } else if (n.question || ['Working', 'Waiting for you', 'Starting'].includes(n.state)) {
        n.cut = true
        n.state = 'Paused'
        n.line = ''
      } else if (n.state === 'Stopped' && n.line === 'Session closed') {
        n.state = 'Idle'
        n.line = 'Ready'
      }
    }
    if (!n.archived && order) {
      n.line = NOT_STARTED
    }
    n.pending = undefined
    n.question = false
  }
  restoreItemWork(view.board)
  view.selected =
    view.board.nodes.find((n) => n.id === view.selected && !n.archived && !n.removed)?.id ??
    view.board.nodes[0]?.id
  view.plan = undefined
}

/** Its programs and its folder: with Ubuntu this can take a while. */
export async function find(view: View) {
  view.roles = migrateRoles(view.roles)
  view.version = app.getVersion()
  view.windows = windows
  view.available = []
  view.error = undefined
  view.ubuntu = await ubuntuInstalled()
  if (
    windows &&
    (hiddenLaunch() || process.argv.includes('--director-mouse-check')) &&
    process.argv.includes('--director-header-check') &&
    /director-check=[0-9a-f]{32}$/.test(root)
  ) {
    return
  }
  try {
    const auto = windows && view.wsl === undefined && !view.folder && !view.board.nodes.length
    await discover(view, view.wsl)
    if (auto && view.ubuntu && !view.available.length) {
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
    if (hiddenLaunch()) return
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

const VERSION = /^v?\d+\.\d+\.\d+$/
export function newer(current: string, tag: string) {
  if (!VERSION.test(tag)) {
    return false
  }
  const old = current.split('.').map(Number)
  const parts = tag.replace(/^v/, '').split('.').map(Number)
  const diff = parts.findIndex((n, i) => old[i] !== n)
  return diff !== -1 && parts[diff] > old[diff]
}
/** The answer to "Check for a new version", and the page with its downloads if there is one. */
export type Release = { text: string; page?: string }
export async function about(): Promise<Release> {
  try {
    const r = await fetch('https://api.github.com/repos/Cipherweave/director/releases/latest', {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(5500),
      headers: { 'User-Agent': 'Director' }
    })
    const body = r.ok ? ((await r.json()) as { tag_name: string }) : undefined
    if (body && VERSION.test(body.tag_name)) {
      const have = app.getVersion()
      // Only a plain version number passes, so the address is always one of our own pages.
      return newer(have, body.tag_name)
        ? {
            text: `Version ${body.tag_name.replace(/^v/, '')} is available. You have ${have}.`,
            page: `https://github.com/Cipherweave/director/releases/tag/${body.tag_name}`
          }
        : { text: `You have the newest version, ${have}.` }
    }
  } catch {
    // Offline or private repository.
  }
  return { text: 'Could not check for a new version. Is this computer online?' }
}
