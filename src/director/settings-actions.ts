import { configureSignals } from './signals'
import { ubuntuShare } from './ubuntu'
import { shell, type BrowserWindow } from 'electron'
import { discover, root } from './runtime'
import { roleFits } from '../shared/agent-map/roles'
import { chooseFolder } from './setup'
import { folderFits, validSettings, type Preferences, type Preset } from './preferences'
import { isOlder } from '../shared/agent-map/newest-model'
import type { Command } from './shared'
import type { Entry } from './workspace'
function withSystemFolders(preset: Preset, view: Entry['view']) {
  if (
    view.windows &&
    preset.ubuntuFolder === undefined &&
    preset.folder &&
    folderFits(preset.folder, true, true)
  ) {
    return { ...preset, ubuntuFolder: preset.folder }
  }
  return { ...preset }
}

export async function editSettings(
  c: Command,
  e: Entry,
  list: Entry[],
  settings: Preferences,
  win: BrowserWindow
) {
  const field = e.view.wsl ? 'ubuntuFolder' : 'folder'
  switch (c.action) {
    case 'settings': {
      const next = c.settings
      if (!next || !validSettings(next)) {
        throw new Error('Choose a valid setting.')
      }
      for (const k of ['director', 'manager', 'helper'] as const) {
        const before = withSystemFolders(settings[k], e.view)
        const folder = next[k][field] ?? before[field]
        const preset = {
          ...next[k],
          exact:
            isOlder(next[k].model) && (next[k].model !== before.model || before.exact)
              ? true
              : undefined,
          folder: before.folder,
          ubuntuFolder: before.ubuntuFolder
        }
        if (folder && folder !== before[field]) {
          const temp = { ...e.view, board: { run: '', nodes: [], areas: [] } }
          await chooseFolder(temp, win, folder)
          preset[field] = temp.folder
        } else {
          preset[field] = folder
        }
        next[k] = preset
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
        settings[k] = { ...withSystemFolders(settings[k], e.view), [field]: temp.folder }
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
      if (c.roles && Object.values(c.roles).every(roleFits)) {
        for (const x of list) {
          x.view.roles = c.roles
        }
      }
      break
  }
  return settings
}
