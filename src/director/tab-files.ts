import { job } from './job-marks'
import { choiceOf } from './model-choices'
import { teamWatch } from './team-watch'
import { track } from './worktime'
import { detachChat, watchTabs } from './attach'
import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { setAgentProcessChatReader } from '../main/memory/agent-process-registry'
import { discover, internalFolder } from './runtime'
import type { Entry } from './workspace'
import { folderFits, presetFolder, type Preferences } from './preferences'
import type { Chat, View, Command } from './shared'
import { stateData, read } from './runs'
import { journal } from './state-journal'
import { stateSaver } from './state-saver'
import { restore } from './setup'
import { failure } from './signals'
export async function nextView(
  c: Command,
  source: View,
  settings: Preferences,
  preference: View['preference'],
  recent: string[],
  win: BrowserWindow
) {
  const previous = source.board.nodes[0]
  if (previous) {
    preference = choiceOf(previous)
  }
  const old = c.action === 'openRun'
  const v: View | undefined = old
    ? await read(c.text!, source, win)
    : {
        board: { nodes: [], areas: [], run: randomUUID() },
        roles: source.roles,
        available: [],
        theme: source.theme,
        unknownTheme: source.unknownTheme,
        wsl: source.wsl,
        terminal: c.action === 'newTerminal',
        folder:
          c.action === 'newTerminal' || c.action === 'resumeClaude'
            ? source.folder
            : presetFolder(settings.director, source.windows, source.wsl) ||
              recent.find((f) => folderFits(f, source.windows, source.wsl)) ||
              source.folder,
        preference: settings.director.agent
          ? {
              agent: settings.director.agent,
              model: settings.director.model ?? '',
              exact: settings.director.exact,
              effort: settings.director.effort ?? preference?.effort
            }
          : preference
            ? { ...preference, effort: settings.director.effort ?? preference.effort }
            : undefined
      }
  if (!v) {
    return
  }
  v.roles = source.roles
  v.theme = source.theme
  v.unknownTheme = source.unknownTheme
  await restore(v)
  return v
}
export async function changeMode(e: Entry, c: Command) {
  const v = {
    ...e.view,
    folder: '',
    blocked: undefined,
    launchError: undefined,
    setupNotice: undefined,
    board: { nodes: [], areas: [], run: randomUUID() },
    draft: true,
    terminal: false,
    selected: undefined
  }
  await discover(v, c.text === 'ubuntu')

  return v
}
export function observeAgents(entries: () => Entry[], update: () => void) {
  watchTabs(() => entries().map((e) => e.view))
  setAgentProcessChatReader((key) => {
    for (const { view } of entries()) {
      const n = view.board.nodes.find((n) => n.id === key)
      if (n) {
        return { agent: n.name, name: n.name, worktreeId: n.folder || view.folder }
      }
    }
    return null
  })
  return teamWatch(entries)
}
export function closeTabs(list: Entry[]) {
  for (const entry of list) {
    try {
      entry.shell?.stop()
    } catch (error) {
      failure('close shell', error, 'tab-files')
    }
    try {
      entry.stop()
    } catch (error) {
      failure('close agents', error, 'tab-files')
    }
  }
}

export async function saveBeforeClose(save: () => void | Promise<void>) {
  try {
    await save()
  } catch (error) {
    failure('save on shutdown', error, 'tab-files')
    console.error('Could not save Director before closing.', error)
  }
}

function countBackground(list: Entry[]) {
  for (const e of list) {
    // Who is under whom is looked up once for all: a board can have tens of thousands of agents.
    const under = new Map<string | null, Chat[]>()
    const kept: Chat[] = []
    for (const n of e.view.board.nodes) {
      if (n.kept) {
        kept.push(n)
      }
      if (!n.archived) {
        const list = under.get(n.parent)
        if (list) {
          list.push(n)
        } else {
          under.set(n.parent, [n])
        }
      }
    }
    for (const n of kept) {
      n.background = e.host.team.count(n, under.get(n.id) ?? [])
    }
  }
}
/** What the window shows next: work time and each Manager's background commands. */
export function refreshNodes(list: Entry[], now = Date.now()) {
  return job('work times', () => {
    list.forEach((e) => track(e.view.board.nodes, now))
    countBackground(list)
  })
}

/** The saved state on disk; a write that fails is written down and tried again. */
export const stateFile = (path: string, state: () => object) => {
  const disk = journal(path, state, {
    failed: (error) => failure('whole-store', error, 'tab-files'),
    later: () => saver.request()
  })
  const saver = stateSaver(disk, {
    gap: 4000,
    failed: (error) => failure('save', error, 'tab-files')
  })
  return { ...saver, held: disk.held }
}

/** The whole saved state: what goes to disk. */
export function stateOf(
  primary: Entry,
  list: Entry[],
  recent: string[],
  preference: View['preference'],
  active: string
) {
  const id = (e: Entry) => e.view.board.run
  countBackground(list)
  return stateData(
    { ...primary.view, recent, preference },
    list.filter((e) => e !== primary).map((e) => e.view),
    active,
    list.map(id)
  )
}

export function recentFolders(recent: string[], folder: string) {
  return folder ? [folder, ...recent.filter((f) => f !== folder)].slice(0, 12) : recent
}
export function reorder(list: Entry[], target?: Entry, dest?: Entry) {
  if (target && dest) {
    const index = list.indexOf(dest)
    list.splice(list.indexOf(target), 1)
    list.splice(index, 0, target)
  }
}

export function resumeCommand(c: Command, view: View, list: Entry[]) {
  const text = c.text?.toLowerCase()
  if (
    !text ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(text) ||
    !view.folder ||
    !view.available.includes('claude')
  ) {
    throw new Error('Choose the original folder and enter a Claude session ID.')
  }
  if (
    list.some((tab) => tab.view.board.nodes.some((n) => n.conversation?.toLowerCase() === text))
  ) {
    throw new Error('This session is already open.')
  }
  return { ...c, text }
}

export async function executeForTab(list: Entry[], args: string[], token?: string) {
  const match = token && list.find((e) => e.host.owns(token))
  if (!match) {
    throw new Error('This command requires a live Director session.')
  }
  return match.host.execute(args, token)
}

export function warmCommand(c: Command): Command {
  return c.action === 'resumeClaude'
    ? { action: 'warm', agent: 'claude', text: c.text }
    : { action: 'warm' }
}

/** A manager becomes a tab of its own: the command that opens its session there. */
export function detachCommand(e: Entry, c: Command): Command {
  const node = e.view.board.nodes.find((n) => n.id === c.id)
  return { action: 'resumeClaude', text: detachChat(e.view, node, e.host.close) }
}

export function rememberFolder(recent: string[], e: Entry) {
  return !e.setup && !internalFolder(e.view.folder) ? recentFolders(recent, e.view.folder) : recent
}
