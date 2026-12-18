import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { setAgentProcessChatReader } from '../main/memory/agent-process-registry'
import { discover } from './runtime'
import type { Entry } from './workspace'
import type { Preferences } from './preferences'
import type { View, Command } from './shared'
import { save, read } from './runs'
import { restore } from './setup'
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
    preference = { agent: previous.agent, model: previous.model, effort: previous.effort }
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
            : settings.director.folder || recent[0] || source.folder,
        preference: settings.director.agent
          ? {
              agent: settings.director.agent,
              model: settings.director.model ?? '',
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
export async function changeMode(e: Entry, settings: Preferences, c: Command) {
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

  for (const k of ['director', 'manager', 'helper'] as const) {
    settings[k] = { ...settings[k], folder: undefined }
  }

  return v
}
export function observeAgents(entries: () => Entry[]) {
  setAgentProcessChatReader((key) => {
    for (const { view } of entries()) {
      const n = view.board.nodes.find((n) => n.id === key)
      if (n) {
        return { agent: n.name, name: n.name, worktreeId: n.folder || view.folder }
      }
    }
    return null
  })
}
export function persist(
  state: string,
  primary: Entry,
  list: Entry[],
  recent: string[],
  preference: View['preference'],
  active: string
) {
  const id = (e: Entry) => e.view.board.run

  for (const e of list) {
    for (const n of e.view.board.nodes) {
      if (n.kept) {
        n.background = e.host.team.count(n)
      }
    }
  }
  save(
    state,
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
