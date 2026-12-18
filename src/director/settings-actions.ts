import { configureSignals } from './signals'
import { ubuntuShare } from './ubuntu'
import { shell, type BrowserWindow } from 'electron'
import { discover, root } from './runtime'
import { roleFits } from '../shared/agent-map/roles'
import { chooseFolder } from './setup'
import { validSettings, type Preferences } from './preferences'
import type { Command } from './shared'
import type { Entry } from './workspace'
export async function editSettings(
  c: Command,
  e: Entry,
  list: Entry[],
  settings: Preferences,
  win: BrowserWindow
) {
  switch (c.action) {
    case 'settings': {
      const next = c.settings
      if (!next || !validSettings(next)) {
        throw new Error('Choose a valid setting.')
      }
      for (const k of ['director', 'manager', 'helper'] as const) {
        const folder = next[k].folder
        if (folder && folder !== settings[k].folder) {
          const temp = { ...e.view, board: { run: '', nodes: [], areas: [] } }
          await chooseFolder(temp, win, folder)
          next[k].folder = temp.folder
        }
      }
      configureSignals(next)
      settings = next
      for (const x of list) {
        x.view.settings = settings
      }

      break
    }
    case 'chooseDefault': {
      const k = c.text
      if (k !== 'director' && k !== 'manager' && k !== 'helper') {
        return settings
      }
      const temp = { ...e.view, folder: '', board: { run: '', nodes: [], areas: [] } }
      await chooseFolder(temp, win, '')
      if (temp.folder) {
        settings[k] = { ...settings[k], folder: temp.folder }
      }
      break
    }
    case 'openFolder': {
      const v = e.view
      if (v.folder) {
        const error = await shell.openPath(v.wsl ? ubuntuShare(v.folder) : v.folder)
        if (error) {
          throw new Error('Could not open this folder.')
        }
      }
      break
    }
    case 'openData':
      await shell.openPath(root)
      break
    case 'accounts': {
      await discover(e.view, e.view.wsl)

      break
    }
    case 'theme':
      for (const x of list) {
        x.view.theme = c.text ?? 'system'
      }
      break
    case 'roles':
      if (c.roles && roleFits(c.roles.director) && roleFits(c.roles.manager)) {
        for (const x of list) {
          x.view.roles = c.roles
        }
      }
      break
  }
  return settings
}
