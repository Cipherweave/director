import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { Tab } from '../../design/agent-map/Tabs'
import type { Command, View } from './shared'
import type { Entry } from './workspace'
import { renderView } from './tab-state'
import { openLink } from './terminal'
import { guestSizes, remoteTerminal, unwatchTerminals } from './program-io'
import { audit, critical, failure } from './signals'
import { openTerminal, toTerminal } from './terminal-feed'
import { network } from './relay-line'
import { remoteHost } from './remote-host'
import { firewallGate } from './remote-gate'
import { remoteGuest } from './remote-guest'
import { guestStore } from './remote-store'
import * as safeKey from './safe-key'
import { deviceName } from './remote-state'
import { cleanView, newestOf, READS, SCREEN } from './remote-rules'
import { parseLink, type Peer } from './remote-wire'

/** What the deck needs of the workspace: its tabs, its queue of commands and a redraw. */
export type Desk = {
  act: (c: Command) => Promise<unknown>
  show: () => void
  find: (run: string) => Entry | undefined
  current: () => string
  quotas: () => View['quotas']
  /** The relay of the settings; empty: none. */
  relay: () => string
}
/** Commands that stay on this computer while a remote tab is open. */
const HERE =
  'view drawn lastScreen keepScreen runs settings accounts roles theme openFolder openData chooseDefault web copy menu about account new newTerminal openRun closeTab shell retryShell'.split(
    ' '
  )
/** About this computer as a whole: no Director tab has to be open. */
const WHOLE = 'sharePassword shareStay shareSeen shareWrite shareRemove shareNewAddress'.split(' ')
const THERE_ONLY = 'folder connect mode install detach resumeClaude'.split(' ')
type Remote = {
  id: string
  peer: Peer
  name: string
  view?: View
  selected?: string
  screens: Set<string>
  /** Drawn again from the start as soon as their text comes; until then the last picture stays. */
  stale: Set<string>
  /** What fits of its terminals in this window, while it shows them. */
  sizes: Map<string, Command>
  /** What of it the other computer knows. It forgets that with the line. */
  said: Map<string, string>
  /** It was let in there once with the password: only then the tab is there again after a restart. */
  met?: boolean
  /** That computer had never let this one in when the tab was opened. */
  first?: boolean
  link: ReturnType<typeof remoteGuest>
}
/**
 * Remote control, both sides, between the window and the workspace. As a host it shares one
 * Director with other computers; as a guest it shows theirs in tabs of its own. The window's
 * commands pass through here: for a remote tab they go to the other computer, the rest stay.
 */
export function remoteDeck(win: BrowserWindow) {
  // A company's network often lets nothing out but through its proxy: the system knows it.
  network.ways = (url) => win.webContents.session.resolveProxy(url)
  let desk: Desk
  let active: string | undefined
  const store = guestStore(safeKey)
  const tabs = new Map<string, Remote>()
  const host = remoteHost(
    {
      changed: () => desk.show(),
      audit: (line) => {
        audit(line)
        if (
          line === 'remote: relay lost' ||
          line === 'remote: relay refused' ||
          line.startsWith('remote: the phone page could not be read:')
        ) {
          critical('remote unavailable', 'remote-deck')
        }
      },
      left: (who, rights) => (rights ? guestSizes(who, rights === 'full') : unwatchTerminals(who)),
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
    },
    safeKey,
    () => desk?.relay() ?? ''
  )
  const gate = firewallGate((line) => {
    audit(line)
    if (line.startsWith('remote: Windows Firewall could not be read')) {
      critical('remote unavailable', 'remote-deck')
    }
  })
  const keep = () =>
    void store
      .keep(
        [...tabs.values()]
          .filter((t) => t.met)
          .map((t) => ({ id: t.id, peer: t.peer, name: t.name }))
      )
      .catch((error: unknown) => failure('save remote tabs', error, 'remote-deck'))
  const known = (peer: Peer) => store.computers().find((c) => c.id === peer.fingerprint)
  /** Kept under the home computer's certificate: the newest link says where it is found. */
  function remember(t: Remote) {
    void store
      .remember({
        id: t.peer.fingerprint,
        name: t.name,
        peer: t.peer,
        met: t.link.info.admitted || known(t.peer)?.met
      })
      .catch((error: unknown) => failure('save computers', error, 'remote-deck'))
  }
  function open(id: string, at: Peer, name: string, secret?: string) {
    const peer = secret ? at : (known(at)?.peer ?? at)
    const key = store.key()
    const tab: Remote = {
      id,
      peer,
      name,
      first: !known(at)?.met,
      screens: new Set(),
      stale: new Set(),
      sizes: new Map(),
      said: new Map(),
      link: remoteGuest(
        peer,
        secret,
        key,
        deviceName(),
        {
          trusted: () => remember(tab),
          view(view) {
            tab.view = view
            desk.show()
          },
          // Two tabs may show one Director: a terminal's text comes from the tab that opened it last.
          term: (screen, text) =>
            tab.screens.has(screen) &&
            toTerminal(screen, tab.stale.delete(screen) ? `\u001bc${text}` : text),
          changed(live) {
            if (tab.link.info.state === 'lost') critical('remote unavailable', 'remote-deck')
            if (live) {
              // Its word alone does not keep the tab: only a password that was typed here and taken.
              const { admitted } = tab.link.info
              const news = !!admitted && !(tab.met && known(peer)?.met)
              if (news || tab.name !== tab.link.info.name) {
                tab.met ||= !!admitted
                tab.name = tab.link.info.name
                keep()
                if (known(peer)) {
                  remember(tab)
                }
              }
              // After a break the screens are drawn again from the start, not on top of the old text.
              redraw(tab)
            }
            if (tab.link.info.state !== 'live') {
              tab.said.clear()
            }
            for (const screen of new Set([...tab.sizes.keys(), ...tab.said.keys()])) {
              void tellSize(tab, screen)
            }
            desk.show()
          }
        },
        !store.gap()
      )
    }
    tabs.set(id, tab)
  }
  /** A new tab on another computer, in front. */
  function connect(peer: Peer, name: string, secret?: string) {
    const id = `remote-${randomUUID()}`
    open(id, peer, name, secret)
    active = id
    keep()
  }
  function shut(picked: Remote) {
    picked.link.close()
    tabs.delete(picked.id)
    // The terminal stays open in the window when another tab shows the same Director.
    for (const screen of picked.screens) {
      const other = [...tabs.values()].find((t) => t.view?.screens?.includes(screen))
      if (other) {
        other.screens.add(screen)
        const size = picked.sizes.get(screen)
        if (size) {
          void resize(other, size)
        }
        void again(other, screen)
      }
    }
    active = active === picked.id ? undefined : active
    keep()
  }
  /** A viewer's window does not size the other computer's terminal, and is not told off for trying. */
  const maySize = ({ link: { info } }: Remote) => info.state === 'live' && info.rights === 'full'
  function resize(tab: Remote, c: Command) {
    if (c.x) {
      tab.sizes.set(c.id!, c)
    } else {
      tab.sizes.delete(c.id!)
    }
    return tellSize(tab, c.id!)
  }
  /** Only what is new there. The answer is for the terminal in this window (program-io.ts). */
  async function tellSize(tab: Remote, id: string) {
    const c = tab.sizes.get(id) ?? { action: 'size', id, x: 0, y: 0 }
    const size = `${[c.x, c.y]}`
    if (!maySize(tab) || (tab.said.get(id) ?? '0,0') === size) {
      return
    }
    tab.said.set(id, size)
    const now = (known: boolean) => {
      if (tab.said.get(id) !== size) {
        return
      }
      if (!known) {
        // What the other computer has is not certain: whatever fits then is said again.
        tab.said.set(id, 'refused')
      } else if (!c.x) {
        tab.said.delete(id)
      }
    }
    try {
      const answer = await tab.link.send(c)
      now(true)
      return answer
    } catch {
      now(false)
    }
  }
  /** The other computer takes 64 commands at once: many terminals ask for their text in turns. */
  function redraw(tab: Remote) {
    const left = [...tab.screens].values()
    for (let i = 0; i < 16; i++) {
      void (async () => {
        for (const screen of left) {
          await again(tab, screen)
        }
      })()
    }
  }
  function again(tab: Remote, screen: string) {
    tab.stale.add(screen)
    return tab.link.send({ action: 'attach', id: screen }).catch(() => undefined)
  }
  for (const saved of store.tabs()) {
    if (saved?.id && saved.peer?.fingerprint) {
      open(saved.id, saved.peer, String(saved.name ?? ''))
      tabs.get(saved.id)!.met = true
    }
  }
  function describe(t: Remote): Tab & { remote: boolean } {
    const nodes = t.view?.board.nodes.filter((n) => !n.archived) ?? []
    const working = nodes.some((n) => n.state === 'Working' || n.reloading)
    // What was last seen holds over a short break; after that nobody knows what they do there.
    const { state, since } = t.link.info
    const known =
      state === 'live' ||
      ((state === 'lost' || state === 'connecting') && Date.now() - since < 15000)
    return {
      id: t.id,
      remote: true,
      folder: t.name || t.peer.host,
      agent: nodes[0]?.agent,
      state: !known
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
    const mine = {
      computers: store.computers().map((c) => ({ id: c.id, name: c.name, address: c.peer.host })),
      keyGap: tab && store.gap()
    }
    if (!tab) {
      return { ...view, ...mine, tabs: list, share }
    }
    const theirs = tab.view
    const board = theirs?.board ?? { nodes: [], areas: [], run: tab.id }
    const picked = board.nodes.some((n) => n.id === tab.selected) ? tab.selected : theirs?.selected
    return {
      ...theirs,
      ...mine,
      board: { ...board, run: tab.id },
      selected: picked,
      folder: theirs?.folder ?? '',
      available: theirs?.available ?? [],
      tabs: list,
      active: tab.id,
      settings: view.settings,
      version: view.version,
      theme: view.theme,
      unknownTheme: view.unknownTheme,
      roles: view.roles,
      dataPath: view.dataPath,
      recent: [],
      share,
      remote: { ...tab.link.info, name: tab.name || tab.link.info.name, first: tab.first }
    }
  }
  /** Each shared Director goes to its guests as its own window would show it, without what stays here. */
  function publish() {
    for (const run of host.runs()) {
      const e = desk.find(run)
      if (!e) {
        host.end(run)
      } else {
        host.publish(run, () => {
          const view = renderView(e, [e], run, [], desk.quotas())
          return cleanView({ ...view, board: newestOf(view.board) })
        })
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
    if (WHOLE.includes(c.action)) {
      return host.act(c, '')
    }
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
      connect(peer, '', secret)
      return desk.show()
    }
    if (c.action === 'remoteComputer') {
      const computer = store.computers().find((x) => x.id === c.id)
      if (!computer) {
        return
      }
      const open = [...tabs.values()].find((t) => t.peer.fingerprint === computer.id)
      if (open && open.link.info.state !== 'ended') {
        active = open.id
      } else {
        if (open) {
          shut(open)
        }
        connect(computer.peer, computer.name)
      }
      return desk.show()
    }
    if (c.action === 'remoteRetry') {
      return tabs.get(c.id ?? '')?.link.retry()
    }
    if (c.action === 'remoteForget') {
      tabs.forEach((t) => t.peer.fingerprint === c.id && shut(t))
      await store.forget(c.id ?? '')
      return desk.show()
    }
    // The password goes to the other computer and nowhere else on this one.
    if (c.action === 'remotePassword') {
      const tab = tabs.get(c.id ?? '')
      if (!tab || !c.bytes) {
        c.bytes?.fill(0)
        throw new Error('No password is asked for right now.')
      }
      tab.link.password(c.bytes)
      return desk.show()
    }
    const picked = tabs.get(c.id ?? '')
    if (c.action === 'pick') {
      active = picked?.id
      return picked ? desk.show() : desk.act(c)
    }
    if (c.action === 'closeTab' && picked) {
      shut(picked)
      return desk.show()
    }
    if (c.action === 'move' && (picked || tabs.has(c.text ?? ''))) {
      return
    }
    const tab = active ? tabs.get(active) : undefined
    if (c.action === 'size' && c.id) {
      // A terminal that leaves the window says so when another tab is already in front.
      const { id } = c
      const sized = [...tabs.values()].find((t) => t.sizes.has(id))
      const at = sized ?? (tab?.view?.screens?.includes(id) ? tab : undefined)
      return at ? resize(at, { action: 'size', id, x: c.x, y: c.y }) : desk.act(c)
    }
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
      const { id } = c
      tabs.forEach((t) => t.screens.delete(id))
      tab.screens.add(id)
      openTerminal(win, id)
    }
    const { run: _run, ...rest } = c.action === 'attachment' ? await attachment(c) : c
    return tab.link.send(rest)
  }
  return {
    act,
    decorate,
    publish,
    bind(to: Desk) {
      desk = to
      void host.start()
    },
    stop() {
      host.stop()
      tabs.forEach((t) => t.link.close())
    }
  }
}
