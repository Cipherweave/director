import type { BrowserWindow } from 'electron'
import { setupTerminal } from './first-run'
import { openTabShell } from './terminal'
import type { Command, View } from './shared'
import type { Entry } from './workspace'

type Tabs = {
  list: Entry[]
  win: BrowserWindow
  current: () => Entry
  next: (c: Command, from: View) => Promise<View | undefined>
  add: (view: View) => Entry
  pick: (tab: Entry) => void
  act: (c: Command) => Promise<unknown>
  preview: () => void
  update: () => void
}

/** Install or sign in: the command runs in a tab the person watches, which closes when it worked. */
export function setupTabs(tabs: Tabs) {
  const running = new Map<string, Entry>()
  return async (c: Command) => {
    const source = tabs.current().view
    const agent = c.agent
    if (!agent) {
      return
    }
    const step = c.text === 'install' ? 'install' : 'signIn'
    const key = `${step} ${agent} ${!!source.wsl}`
    const open = running.get(key)
    if (open?.shell && tabs.list.includes(open)) {
      tabs.pick(open)
      return tabs.update()
    }
    const view = await tabs.next({ action: 'newTerminal' }, source)
    if (!view) {
      return
    }
    const { folder, ...run } = setupTerminal(source, agent, step)
    view.folder = folder
    const tab = tabs.add(view)
    tab.setup = true
    running.set(key, tab)
    tabs.pick(tab)
    const done = () => {
      const id = tab.view.board.run
      tabs.act({ action: 'closeTab', id, force: true }).catch(() => undefined)
    }
    openTabShell(tab, tabs.win, tabs.preview, { ...run, done })
    tabs.update()
  }
}
