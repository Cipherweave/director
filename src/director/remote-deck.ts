import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { Tab } from '../../design/agent-map/Tabs'
import type { Command, View } from './shared'
import type { Entry } from './workspace'
import { renderView } from './tab-state'
import { openLink } from './terminal'
import { remoteTerminal, unwatchTerminals } from './program-io'
import { audit, failure } from './signals'
import { remoteHost } from './remote-host'
import { firewallGate } from './remote-gate'
import { remoteGuest } from './remote-guest'
import { guestStore } from './remote-store'
import { deviceName } from './remote-state'
import { cleanView, READS, SCREEN } from './remote-rules'
import { parseLink, type Peer } from './remote-wire'

/** What the deck needs of the workspace: its tabs, its queue of commands and a redraw. */
export type Desk = {
  act: (c: Command) => Promise<unknown>
  show: () => void
  find: (run: string) => Entry | undefined
  current: () => string
  quotas: () => View['quotas']
}
/** Commands that stay on this computer while a remote tab is open. */
const HERE =
  'view drawn lastScreen keepScreen runs settings accounts roles theme openFolder openData chooseDefault web copy menu about account new newTerminal openRun closeTab shell retryShell'.split(
    ' '
  )
const THERE_ONLY = 'folder connect mode install detach resumeClaude'.split(' ')
type Remote = {
  id: string
  peer: Peer
  name: string
  view?: View
  selected?: string
  screens: Set<string>
  link: ReturnType<typeof remoteGuest>
}
/**
 * Remote control, both sides, between the window and the workspace. As a host it shares one
 * Director with other computers; as a guest it shows theirs in tabs of its own. The window's
 * commands pass through here: for a remote tab they go to the other computer, the rest stay.
 */
export function remoteDeck(win: BrowserWindow) {
  let desk: Desk
  let fit = 0
  let active: string | undefined
  const store = guestStore()
  const tabs = new Map<string, Remote>()
  const toWindow = (id: string, text: string) => {
    if (!win.isDestroyed()) {
      win.webContents.send('terminal', id, text)
    }
  }
  const host = remoteHost({
    changed: () => desk.show(),
    audit,
    left(who, sized) {
      unwatchTerminals(who)
      // The terminal follows whoever sized it last: when a guest leaves, this window sizes it again.
      fit += sized ? 1 : 0
      desk.show()
    },
    async run(run, c, who, out) {
      const e = desk.find(run)
      if (!e) {
        throw new Error('That Director was closed on the other computer.')
      }
      if (SCREEN.includes(c.action)) {
        return remoteTerminal(c, e, who, out)
      }
      return READS.includes(c.action) ? e.act(c) : desk.act({ ...c, run })
    }
  })
  const gate = firewallGate(audit)
  const keep = () =>
    void store
      .keep([...tabs.values()].map((t) => ({ id: t.id, peer: t.peer, name: t.name })))
      .catch((error: unknown) => failure('save remote tabs', error))
  function open(id: string, peer: Peer, name: string, secret?: string) {
    const tab: Remote = {
      id,
      peer,
      name,
      screens: new Set(),
      link: remoteGuest(peer, secret, store.key(), deviceName(), {
        view(view) {
          tab.view = view
          desk.show()
        },
        term: toWindow,
        changed(live) {
          if (live) {
            if (tab.name !== tab.link.info.name) {
              tab.name = tab.link.info.name
              keep()
            }
            // After a break the screens are drawn again from the start, not on top of the old text.
            for (const screen of tab.screens) {
              toWindow(screen, '\u001bc')
              void tab.link.send({ action: 'attach', id: screen }).catch(() => undefined)
            }
          }
          desk.show()
        }
      })
    }
    tabs.set(id, tab)
  }
  for (const saved of store.tabs()) {
    if (saved?.id && saved.peer?.fingerprint) {
      open(saved.id, saved.peer, String(saved.name ?? ''))
    }
  }
  function describe(t: Remote): Tab & { remote: boolean } {
    const nodes = t.view?.board.nodes.filter((n) => !n.archived) ?? []
    const working = nodes.some((n) => n.state === 'Working' || n.reloading)
    return {
      id: t.id,
      remote: true,
      folder: t.name || t.peer.host,
      agent: nodes[0]?.agent,
      state:
        t.link.info.state !== 'live'
          ? 'Idle'
          : nodes.some((n) => n.question || n.state === 'Waiting for you')
            ? 'Waiting for you'
            : working
              ? 'Working'
              : (nodes[0]?.state ?? 'Idle')
    }
  }
  /** The view the window gets: this computer's own, or the other computer's when its tab is open. */
  function decorate(view: View): View {
    const list = [...(view.tabs ?? []), ...[...tabs.values()].map(describe)]
    const share = { ...host.state(view.board.run), firewall: gate.note(view.board.run) }
    const tab = active ? tabs.get(active) : undefined
    if (!tab) {
      return { ...view, tabs: list, share, fit }
    }
    const theirs = tab.view
    const board = theirs?.board ?? { nodes: [], areas: [], run: tab.id }
    const picked = board.nodes.some((n) => n.id === tab.selected) ? tab.selected : theirs?.selected
    return {
      ...theirs,
      board: { ...board, run: tab.id },
      selected: picked,
      folder: theirs?.folder ?? '',
      available: theirs?.available ?? [],
      tabs: list,
      active: tab.id,
      settings: view.settings,
      theme: view.theme,
      unknownTheme: view.unknownTheme,
      roles: view.roles,
      dataPath: view.dataPath,
      recent: [],
      share,
      remote: { ...tab.link.info, name: tab.name || tab.link.info.name }
    }
  }
  /** Each shared Director goes to its guests as its own window would show it, without what stays here. */
  function publish() {
    for (const run of host.runs()) {
      const e = desk.find(run)
      if (!e) {
        host.end(run)
      } else {
        host.publish(run, () => cleanView(renderView(e, [e], run, [], desk.quotas())))
      }
    }
  }
  async function attachment(c: Command): Promise<Command> {
    if (!c.text || c.bytes) {
      return c
    }
    if ((await stat(c.text)).size > 25 * 1048576) {
      throw new Error('Files over 25 MB cannot be sent to the other computer.')
    }
    return { ...c, text: '', bytes: await readFile(c.text), name: c.name || basename(c.text) }
  }
  async function act(c: Command): Promise<unknown> {
    if (c.action.startsWith('share')) {
      const run = c.run ?? desk.current()
      const e = desk.find(run)
      if (!e || e.view.terminal) {
        throw new Error('Open a Director tab to share it.')
      }
      if (c.action === 'shareStart' && (await gate.holds(run, c))) {
        return desk.show()
      }
      const start = c.action === 'shareAllow' ? await gate.allow(run) : c
      return start ? host.act(start, run) : desk.show()
    }
    if (c.action === 'remoteOpen') {
      const { secret, ...peer } = parseLink(c.text ?? '')
      const id = `remote-${randomUUID()}`
      open(id, peer, '', secret)
      active = id
      keep()
      return desk.show()
    }
    const picked = tabs.get(c.id ?? '')
    if (c.action === 'pick') {
      active = picked?.id
      return picked ? desk.show() : desk.act(c)
    }
    if (c.action === 'closeTab' && picked) {
      picked.link.close()
      tabs.delete(picked.id)
      active = active === picked.id ? undefined : active
      keep()
      return desk.show()
    }
    if (c.action === 'move' && (picked || tabs.has(c.text ?? ''))) {
      return
    }
    const tab = active ? tabs.get(active) : undefined
    if (!tab || HERE.includes(c.action)) {
      if (['new', 'newTerminal', 'openRun'].includes(c.action)) {
        active = undefined
      }
      return desk.act(c)
    }
    if (THERE_ONLY.includes(c.action)) {
      throw new Error('Do this at the other computer.')
    }
    if (c.action === 'select') {
      tab.selected = c.id
      return desk.show()
    }
    if (c.action === 'link') {
      return openLink(c.text ?? '')
    }
    if (c.action === 'paste') {
      return win.webContents.paste()
    }
    if (c.action === 'attach' && c.id) {
      tab.screens.add(c.id)
    }
    if (c.action === 'size' && tab.link.info.rights !== 'full') {
      // A viewer's window does not size the other computer's terminal, and is not told off for trying.
      return
    }
    const { run: _run, ...rest } = c.action === 'attachment' ? await attachment(c) : c
    return tab.link.send(rest)
  }
  return {
    act,
    decorate,
    publish,
    bind: (to: Desk) => (desk = to),
    stop() {
      host.stop()
      tabs.forEach((t) => t.link.close())
    }
  }
}
