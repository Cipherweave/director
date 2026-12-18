import { termAction } from './program-io'
import { describe, notify, renderView } from './tab-state'
import { editSettings } from './settings-actions'
import { initial as base } from './preferences'
import {
  warmCommand,
  executeForTab,
  resumeCommand,
  recentFolders,
  reorder,
  nextView,
  changeMode,
  observeAgents,
  persist
} from './tab-files'
import type { BrowserWindow } from 'electron'
import { controller } from './controller'
import { restore, chooseFolder } from './setup'
import { internalFolder } from './runtime'
import { runs, archive } from './runs'
import { automaticLimits } from './quota'
import { type terminal, openLink, openTabShell } from './terminal'
import type { Command, View } from './shared'
export type Entry = ReturnType<typeof controller> & { shell?: ReturnType<typeof terminal> }
export function workspace(
  saved: View & { others?: View[]; order?: string[] },
  state: string,
  win: BrowserWindow
) {
  const { others = [], order = [], active: initial, ...first } = saved
  let active = initial ?? first.board.run,
    last = first.board.run,
    closed = false
  let settings = { ...base, ...first.settings }
  const notices = new Map<string, string>()
  let recent = (first.recent ?? []).filter((f) => !internalFolder(f)),
    preference = first.preference
  const list: Entry[] = []
  const id = (e: Entry) => e.view.board.run
  const find = (key: string) => list.find((e) => id(e) === key)
  const selected = () => find(active) ?? list[0]
  const current = () => find(last) ?? list.find((e) => !e.view.terminal) ?? selected()
  const limits = automaticLimits(first, new Map(), preview)
  const add = (v: View) => {
    v.settings = settings
    const e: Entry = controller(v, win, update, preview, limits)
    list.push(e)
    return e
  }
  add(first)
  others.forEach(add)
  list.sort((a, b) => order.indexOf(id(a)) - order.indexOf(id(b)))
  let timer: ReturnType<typeof setTimeout> | undefined
  const snapshot = () => renderView(current(), list, active, recent, limits.status())
  function publish() {
    if (!closed && !win.isDestroyed()) {
      win.webContents.send('view', snapshot())
    }
  }
  function preview() {
    if (!closed) {
      timer ??= setTimeout(() => {
        timer = undefined
        publish()
      }, 40)
    }
  }
  function update() {
    if (closed || !list.length) {
      return
    }
    notify(list, settings, notices)
    persist(state, current(), list, recent, preference, active)
    publish()
  }
  function remember(e: Entry) {
    if (!internalFolder(e.view.folder)) {
      recent = recentFolders(recent, e.view.folder)
    }
  }
  function pick(e: Entry) {
    active = id(e)
    if (!e.view.terminal) {
      last = active
    }
    remember(e)
  }
  async function create(c: Command) {
    const source = current().view
    const old = c.action === 'openRun'
    if (old && find(c.text ?? '')) {
      return
    }
    const v = await nextView(c, source, settings, preference, recent, win)
    if (!v || closed) {
      return
    }
    const e = add(v)
    pick(e)
    update()
    if (!old) {
      if (v.terminal) {
        openTabShell(e, win, preview)
      } else if (v.folder) {
        await e.act(warmCommand(c))
      }
    }
    update()
  }
  async function remove(e: Entry, force?: boolean) {
    if (!force && (describe(e).count || e.shell)) {
      throw new Error('Confirm closing this tab first.')
    }
    const replacement =
      list.length === 1
        ? await nextView({ action: 'new' }, e.view, settings, preference, recent, win)
        : undefined
    if (closed) {
      return
    }
    archive(e.view)
    list.splice(list.indexOf(e), 1)
    e.shell?.stop()
    notices.delete(id(e))
    e.stop()
    if (!list.length) {
      const empty = add(replacement ?? e.view)
      pick(empty)
      update()
      if (empty.view.folder) {
        await empty.act({ action: 'warm' })
      }
    } else {
      if (last === id(e)) {
        last = id(list.find((x) => !x.view.terminal) ?? list[0])
      }
      if (active === id(e)) {
        pick(current())
      }
    }
    update()
  }
  observeAgents(() => list)
  const ready = (async () => {
    for (const e of list) {
      await restore(e.view)
    }
    if (closed) {
      return
    }
    const e = current()
    if (!recent.length) {
      remember(e)
    }
    limits.refresh(e.view, e.host.clients)
    if (!e.view.terminal && e.view.folder && !e.view.board.nodes.length && !initial) {
      await e.act({ action: 'warm' })
    } else if (!initial) {
      update()
    }
  })()
  const interval = setInterval(() => {
    for (const e of list) {
      e.jobs.sweep()
    }
  }, 2000)
  async function change(c: Command) {
    if (closed) {
      return
    }
    const target = find(c.id ?? '')
    const e = c.run ? find(c.run) : current()
    if (!e) {
      throw new Error('Tab already closed.')
    }
    switch (c.action) {
      case 'continueAll':
        for (const tab of list) {
          await tab.act(c)
        }
        return
      case 'resumeClaude':
        return create(resumeCommand(c, e.view, list))
      case 'new':
      case 'newTerminal':
      case 'openRun':
        return create(c)
      case 'pick':
        if (target) {
          pick(target)
        }
        break
      case 'move':
        reorder(list, target, find(c.text ?? ''))
        break
      case 'closeTab':
        if (target) {
          return remove(target, c.force)
        }
        return
      case 'retryShell':
        if (target?.view.terminal && target === selected() && target.shell) {
          target.shell.stop()
          update()
          openTabShell(target, win, preview)
        }
        break
      case 'shell':
        if (target && target.view.terminal) {
          if (c.text !== undefined && !target.shell) {
            await chooseFolder(target.view, win, c.text)
          }
          remember(target)
          openTabShell(target, win, preview)
        }
        break
      case 'settings':
      case 'accounts':
      case 'roles':
      case 'theme':
      case 'openFolder':
      case 'openData':
      case 'chooseDefault':
        settings = await editSettings(c, e, list, settings, win)
        if (c.action === 'settings' || c.action === 'accounts') {
          limits.refresh(e.view, e.host.clients)
        }
        break
      case 'mode': {
        const v = await changeMode(e, settings, c)
        recent = []
        if ((!e.view.draft && e.view.board.nodes.length) || e.view.terminal) {
          pick(add(v))
        } else {
          e.stop()
          Object.assign(e.view, v, { board: { ...v.board, run: id(e) } })
          pick(e)
        }
        if (v.folder) {
          await current().act({ action: 'warm' })
        }
        limits.refresh(current().view, current().host.clients)
        break
      }
      default: {
        if (e.view.terminal && c.action !== 'connect') {
          return
        }
        const result = await e.act(c)
        if (['folder', 'configure', 'send', 'warm', 'connect', 'start'].includes(c.action)) {
          const root = e.view.board.nodes[0]
          if (root) {
            preference = { agent: root.agent, model: root.model, effort: root.effort }
          }
          remember(e)
          limits.refresh(e.view, e.host.clients)
          update()
        }
        return result
      }
    }
    update()
  }
  let queue = Promise.resolve<unknown>(undefined)
  async function act(c: Command) {
    await ready
    if (c.action === 'view') {
      return snapshot()
    }
    if (c.action === 'runs') {
      return runs(current().view).filter((row) => !find(row.id))
    }
    if (c.action === 'web') {
      return openLink(c.text ?? '')
    }
    if (['link', 'paste', 'attach', 'size', 'input', 'attachment', 'slash'].includes(c.action)) {
      return termAction(c, win, selected(), find(c.id ?? ''))
    }
    if (['sample', 'models', 'limits', 'about', 'account'].includes(c.action)) {
      return current().act(c)
    }
    const scoped = { ...c, run: c.run ?? id(current()) }
    const result = queue.then(() => change(scoped))
    queue = result.catch(() => undefined)
    return result
  }
  function stop() {
    persist(state, current(), list, recent, preference, active)
    closed = true
    clearInterval(interval)
    clearTimeout(timer)
    limits.stop()
    for (const e of list) {
      e.shell?.stop()
      e.stop()
    }
  }
  return { stop, act, execute: executeForTab.bind(null, list) }
}
