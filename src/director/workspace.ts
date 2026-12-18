import { describe, notify, renderView } from './tab-state'
import { editSettings } from './settings-actions'
import { initial as base } from './preferences'
import { nextView, changeMode, observeAgents, persist } from './tab-files'
import type { BrowserWindow } from 'electron'
import { controller } from './controller'
import { initialFolder, restore, chooseFolder } from './setup'
import { runs, archive } from './runs'
import { automaticLimits } from './quota'
import { openLink, terminal } from './terminal'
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
  let settings = first.settings ?? base
  const notices = new Map<string, string>()
  let recent = first.recent ?? [],
    preference = first.preference
  let list: Entry[] = []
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
  for (const v of [first, ...others]) {
    add(v)
  }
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
    const { folder } = e.view
    if (folder) {
      recent = [folder, ...recent.filter((f) => f !== folder)].slice(0, 12)
    }
  }
  function pick(e: Entry) {
    active = id(e)
    if (!e.view.terminal) {
      last = active
    }
    remember(e)
  }
  function openShell(e: Entry) {
    if (!e.view.terminal || e.shell || !e.view.folder) {
      return
    }
    e.shell = terminal(win, id(e), e.view.folder, settings.shell, () => {
      e.shell = undefined
      preview()
    })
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
        openShell(e)
      } else if (v.folder) {
        await e.act({ action: 'warm' })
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
    list = list.filter((x) => x !== e)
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
    if (!initial) {
      await initialFolder(e.view, win)
    }
    if (!recent.length) {
      remember(e)
    }
    limits.refresh(e.view, e.host.clients)
    if (!e.view.terminal && e.view.folder && !e.view.board.nodes.length && !initial) {
      await e.act({ action: 'warm' })
    }
  })()
  const interval = setInterval(() => {
    for (const e of list) {
      e.jobs.sweep()
    }
  }, 2000)
  async function execute(args: string[], token?: string) {
    const match = token && list.find((e) => e.host.owns(token))
    if (!match) {
      throw new Error('This command requires a live Director session.')
    }
    return match.host.execute(args, token)
  }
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
      case 'new':
      case 'newTerminal':
      case 'openRun':
        return create(c)
      case 'pick':
        if (target) {
          pick(target)
        }
        break
      case 'move': {
        const dest = find(c.text ?? '')
        if (target && dest) {
          const index = list.indexOf(dest)
          list.splice(list.indexOf(target), 1)
          list.splice(index, 0, target)
        }
        break
      }
      case 'closeTab':
        if (target) {
          return remove(target, c.force)
        }
        return
      case 'shell':
        if (target && target.view.terminal) {
          if (c.text !== undefined && !target.shell) {
            await chooseFolder(target.view, win, c.text)
          }
          remember(target)
          openShell(target)
        }
        break
      case 'settings':
      case 'accounts':
      case 'roles':
      case 'theme':
      case 'openData':
      case 'chooseDefault':
        settings = await editSettings(c, e, list, settings, win)
        if (c.action === 'settings' || c.action === 'accounts') {
          limits.refresh(e.view, e.host.clients)
        }
        break
      case 'mode': {
        const v = await changeMode(e, settings, c)
        await initialFolder(v, win)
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
    if (c.action === 'link' && c.id === active && selected().shell) {
      return openLink(c.text ?? '')
    }
    if (c.action === 'paste' && c.id === active && selected().shell) {
      return win.webContents.paste()
    }
    if (['attach', 'size', 'input'].includes(c.action)) {
      return find(c.id ?? '')?.shell?.send(c)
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
    closed = true
    clearInterval(interval)
    clearTimeout(timer)
    limits.stop()
    for (const e of list) {
      e.shell?.stop()
      e.stop()
    }
  }
  return { stop, act, execute }
}
