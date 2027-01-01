import { memoryStop } from './memory-stop'
import { operation } from './stall-watch'
import { keepWorkingAtClose } from './at-close'
import { job } from './job-marks'
import { TERMINAL, termAction } from './program-io'
import { describe, notify, renderView } from './tab-state'
import { windowBoards } from './window-view'
import { turns } from './turns'
import { audit, critical } from './signals'
import { startup } from './startup'
import { editSettings } from './settings-actions'
import { choiceOf } from './model-choices'
import { initial as base } from './preferences'
import {
  warmCommand,
  executeForTab,
  detachCommand,
  resumeCommand,
  rememberFolder,
  reorder,
  nextView,
  changeMode,
  observeAgents,
  stateOf,
  stateFile,
  refreshNodes,
  saveBeforeClose,
  closeTabs
} from './tab-files'
import type { BrowserWindow } from 'electron'
import { controller } from './controller'
import { chooseFolder } from './setup'
import { internalFolder, root } from './runtime'
import { runs, archive } from './runs'
import { setupTabs } from './setup-tab'
import { automaticLimits } from './quota'
import { type TabShell, openLink, openTabShell } from './terminal'
import type { Command, View } from './shared'
import { leaveTerminal, terminalDrawn } from './terminal-feed'
import { oneAtATime } from './one-at-a-time'
import { windowFeed } from './window-changes'
import { clearing, closeOld } from './old-rows'
import { keepWarm } from './keep-warm'
export type Entry = ReturnType<typeof controller> & TabShell
export function workspace(
  saved: View & { others?: View[]; order?: string[] },
  state: string,
  win: BrowserWindow,
  remote: { decorate: (v: View) => View; publish: () => void }
) {
  const { others = [], order = [], active: initial, ...first } = saved
  let active = initial ?? first.board.run,
    last = first.board.run,
    closed = false
  let settings = { ...base, ...first.settings }
  const notices = new Map<string, string>()
  let recent = (first.recent ?? []).filter((f) => !internalFolder(f))
  let preference = first.preference
  const list: Entry[] = []
  const id = (e: Entry) => e.view.board.run
  const find = (key: string) => list.find((e) => id(e) === key)
  const selected = () => find(active) ?? list[0]
  const current = () => find(last) ?? list.find((e) => !e.view.terminal) ?? selected()
  const limits = automaticLimits(first, new Map(), preview)
  const ended = clearing(state, () => list.map((e) => e.view), {
    update,
    saved: () => saver.saved(),
    log: (line) => {
      audit(line)
      if (!/^old rows: \d+ moved to a file, \d+ stay$/.test(line))
        critical('state save', 'workspace')
    }
  })
  const add = (v: View) => {
    v.settings = settings
    ended.now(v)
    const e: Entry = controller(v, win, update, preview, limits, () => saver.saved())
    list.push(e)
    e.host.steppedBy(memory.step)
    return e
  }
  const memory = memoryStop(() => list.filter((e) => !e.view.terminal), update)
  add(first)
  others.forEach(add)
  list.sort((a, b) => order.indexOf(id(a)) - order.indexOf(id(b)))
  let timer: ReturnType<typeof setTimeout> | undefined
  const saver = stateFile(state, () => stateOf(current(), list, recent, preference, active))
  const warm = keepWarm(
    () => settings.keepWarm !== false,
    () => [...list.map((e) => e.view.board), saver.held()]
  )
  const boards = windowBoards(() => picture.request())
  const snapshot = () =>
    remote.decorate(renderView(current(), list, active, recent, limits.status(), boards.board))
  const feed = windowFeed(
    (update) => {
      try {
        win.webContents.send('view', update)
      } catch (error) {
        if (!closed && !win.isDestroyed()) critical('window send', 'workspace', error)
        throw error
      }
    },
    undefined,
    boards
  )
  const picture: ReturnType<typeof oneAtATime> = oneAtATime(
    () => !closed && !win.isDestroyed() && job('window view', () => feed.tell(snapshot()))
  )
  function publish() {
    if (!closed && !win.isDestroyed()) {
      refreshNodes(list)
      boards.changed()
      picture.request()
      remote.publish()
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
    job('notices', () => notify(list, settings, notices))
    saver.request()
    preview()
  }
  function pick(e: Entry) {
    active = id(e)
    if (!e.view.terminal) {
      last = active
    }
    recent = rememberFolder(recent, e)
  }
  const next = (c: Command, from: View) => nextView(c, from, settings, preference, recent, win)
  async function create(c: Command) {
    const source = current().view
    const old = c.action === 'openRun'
    if (old && find(c.text ?? '')) {
      return
    }
    const v = await next(c, source)
    if (!v || closed) {
      return
    }
    await ended.open(v)
    if (closed) {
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
    const replacement = list.length === 1 ? await next({ action: 'new' }, e.view) : undefined
    if (closed) {
      return
    }
    await archive(e.view)
    list.splice(list.indexOf(e), 1)
    e.shell?.stop()
    notices.delete(id(e))
    e.stop()
    closeOld(id(e))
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
  const watchTeam = observeAgents(() => list, update)
  const opening = startup(list, first.build, update, current, () => closed)
  const ready = (async () => {
    await opening.ready
    if (closed) {
      return
    }
    const e = current()
    if (!recent.length) {
      recent = rememberFolder(recent, e)
    }
    limits.refresh(e.view, e.host.clients)
    if (!e.view.terminal && e.view.folder && !e.view.board.nodes.length && !initial) {
      await e.act({ action: 'warm' })
    } else if (!initial) {
      update()
    }
  })()
  const interval = setInterval(
    () =>
      operation('workspace timer', () => {
        for (const e of list) {
          e.jobs.sweep()
          e.host.wake()
        }
        void watchTeam().catch(() => undefined)
      }),
    2000
  )
  const memoryWatch = setInterval(() => operation('memory watch', memory.look), 1000)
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
      case 'resumeClaude':
      case 'detach':
        return create(c.action === 'detach' ? detachCommand(e, c) : resumeCommand(c, e.view, list))
      case 'new':
      case 'newTerminal':
      case 'openRun':
        return create(c)
      case 'setup':
        return setup(c)
      case 'pick':
        pick(target ?? selected())
        break
      case 'move':
        reorder(list, target, find(c.text ?? ''))
        break
      case 'closeTab':
        return target ? remove(target, c.force) : undefined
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
          recent = rememberFolder(recent, target)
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
        const v = await changeMode(e, c)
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
          preference = choiceOf(e.view.board.nodes[0]) ?? preference
          recent = rememberFolder(recent, e)
          limits.refresh(e.view, e.host.clients)
          update()
        }
        return result
      }
    }
    update()
  }
  const turn = turns((line) => {
    audit(line)
    critical('command timeout', 'workspace')
  })
  const setup = setupTabs({ list, win, preview, pick, act, next, add, update, current })
  /**
   * For a window that begins anew: it goes the same way as every other update. So the window itself,
   * which says what it has, gets only the error of it in the answer.
   */
  function whole(c: Command) {
    picture.request()
    const now = snapshot()
    return c.after === undefined ? now : { folder: now.folder, error: now.error }
  }
  async function act(c: Command) {
    if (c.action === 'drawn' && c.id) {
      return c.force ? leaveTerminal(c.id) : terminalDrawn(c.id)
    }
    if (c.action === 'drawn') {
      if (feed.has(c.after)) {
        picture.taken()
      } else if (c.force) {
        // Nothing came to it for a while, and it does not have the last one: that was lost.
        feed.again()
        picture.taken()
        picture.request()
      }
      return
    }
    // A window that begins anew: nothing that went before counts.
    if (c.action === 'view') {
      feed.again()
      picture.taken()
    }
    if (opening.handles(c)) {
      return c.action === 'view' ? whole(c) : opening.picture(c)
    }
    await ready
    if (c.action === 'view' || c.action === 'web') {
      return c.action === 'view' ? whole(c) : openLink(c.text ?? '')
    }
    if (c.action === 'runs') {
      return (await runs(current().view)).filter((row) => !find(row.id))
    }
    if (TERMINAL.includes(c.action)) {
      return termAction(c, win, selected(), find(c.id ?? ''))
    }
    if (
      ['sample', 'breakdown', 'models', 'limits', 'about', 'account', 'typing'].includes(c.action)
    ) {
      return current().act(c)
    }
    const scoped = { ...c, run: c.run ?? id(current()) }
    return turn(c.action, () => change(scoped), c.action !== 'resumeClaude')
  }
  const save = { soon: saver.saved, last: () => saveBeforeClose(saver.flush) }
  async function stop() {
    if (!closed) {
      closed = true
      keepWorkingAtClose(
        root,
        list.map((e) => e.view)
      )
      const saved = saveBeforeClose(saver.close)
      clearInterval(interval)
      clearInterval(memoryWatch)
      ended.stop()
      warm()
      clearTimeout(timer)
      limits.stop()
      closeTabs(list)
      await saved
    }
  }
  const execute = executeForTab.bind(null, list)
  const [quotas, here] = [() => limits.status(), () => id(current())]
  const relay = () => settings.relay ?? ''
  return { stop, save, act, execute, find, show: preview, quotas, relay, current: here, list }
}
