import type { BrowserWindow } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import type { RemoteInfo } from './remote-guest'
import type { Chat, Command, View } from './shared'

type Guest = {
  info: Partial<RemoteInfo>
  sent: Command[]
  closed?: boolean
  on: {
    view: (v: View) => void
    term: (id: string, text: string) => void
    changed: (live: boolean) => void
  }
}
const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return {
    history: undefined as Promise<string> | undefined,
    guests: [] as unknown[],
    wait: undefined as (() => Promise<void>) | undefined
  }
})
vi.mock('./terminal-history', () => ({ printedHistory: () => fake.history }))
vi.mock('./remote-store', () => ({
  guestStore: () => ({
    tabs: () => [],
    computers: () => [],
    gap: () => undefined,
    keep: async () => {},
    key: () => undefined
  })
}))
vi.mock('./remote-host', () => ({
  remoteHost: () => ({ start() {}, state: () => ({}), runs: () => [], stop() {} })
}))
vi.mock('./remote-gate', () => ({ firewallGate: () => ({ note: () => undefined }) }))
vi.mock('./remote-wire', async (original) => ({
  ...(await original<object>()),
  parseLink: () => ({ host: 'there', fingerprint: 'x' })
}))
vi.mock('./remote-guest', () => ({
  remoteGuest: (_p: unknown, _s: unknown, _k: unknown, _d: unknown, on: Guest['on']) => {
    const guest: Guest = { info: { state: 'live', name: 'There' }, sent: [], on }
    fake.guests.push(guest)
    return {
      info: guest.info,
      send: async (c: Command) => {
        guest.sent.push(c)
        await fake.wait?.()
      },
      close: () => (guest.closed = true)
    }
  }
}))
import {
  guestSizes,
  programPort,
  remoteTerminal,
  terminalCommand,
  unwatchTerminals
} from './program-io'
import { remoteDeck, type Desk } from './remote-deck'
import { screenTail } from './screen-tail'
import { leaveTerminal, openTerminal, terminalDrawn, toTerminal } from './terminal-feed'
import { sizeSign } from './terminal-grid'

let sent: string[] = []
const win = {
  isDestroyed: () => false,
  webContents: { send: (_: string, _id: string, text: string) => sent.push(text) }
} as unknown as BrowserWindow
beforeEach(() => {
  sent = []
  leaveTerminal()
})
const settle = () => new Promise((done) => setTimeout(done))

/** An agent that was loaded again: the text of its program before is still being read. */
function loadedAgain(key: string) {
  let ready = (_: string) => {}
  fake.history = new Promise((done) => (ready = done))
  const guard = { send: (c: Command, sized?: () => void) => c.x && sized?.(), redraw() {} } as never
  const node = { id: key, parent: 'd', messages: [] } as unknown as Chat
  programPort(`${key}-old`, guard, screenTail(), node)
  void terminalCommand({ action: 'size', id: `${key}-old`, x: 80, y: 2 }, win, node)
  const next = { ...node, reloading: 'yes', screen: `${key}-old` } as Chat
  const port = programPort(key, guard, screenTail(), next)
  return { port, ready, attach: () => terminalCommand({ action: 'attach', id: key }, win) }
}
it('sends nothing to a terminal that left the window while its history was read', async () => {
  const { port, ready, attach } = loadedAgain('a')
  port.write('screen')
  const opened = attach()
  leaveTerminal('a')
  ready('before')
  await opened
  port.write('more')
  expect(sent).toEqual([])
})
it('sends the text once to a terminal that was left and opened again meanwhile', async () => {
  const { port, ready, attach } = loadedAgain('b')
  port.write('screen')
  const first = attach()
  leaveTerminal('b')
  const second = attach()
  ready('before')
  await Promise.all([first, second])
  terminalDrawn('b')
  expect(sent).toEqual(['before\r\n\r\n', 'screen'])
})
it('keeps the history from before the agent was loaded again, also after a cut', async () => {
  const { port, ready, attach } = loadedAgain('c')
  port.write('screen')
  ready('before')
  await attach()
  for (let i = 0; i < 9 * 1024; i++) {
    port.write(`${'x'.repeat(1023)}\n`)
  }
  terminalDrawn('c')
  expect(sent.at(-1)!.slice(0, 20)).toContain('\u001bcbefore\r\n\r\n')
  expect(sent.at(-1)!.length).toBeGreaterThan(5e6)
})

/** Two tabs of this window that show the same Director of another computer. */
async function twoTabs() {
  fake.guests = []
  const deck = remoteDeck(win)
  deck.bind({ show() {}, act: async () => {} } as unknown as Desk)
  await deck.act({ action: 'remoteOpen', text: 'link' })
  await deck.act({ action: 'remoteOpen', text: 'link' })
  const guests = fake.guests as Guest[]
  const nodes = [{ id: 'x', screen: 's' }]
  guests.forEach((g) => g.on.view({ board: { nodes }, screens: ['s'] } as unknown as View))
  const ids = deck.decorate({ board: { run: 'here' } } as unknown as View).tabs!.map((t) => t.id)
  const say = (text: string) => guests.forEach((g) => g.closed || g.on.term('s', text))
  return { deck, guests, ids, say }
}
it('goes on in the other tab when one of two tabs of a Director is closed', async () => {
  const { deck, ids, say } = await twoTabs()
  await deck.act({ action: 'pick', id: ids[0] })
  await deck.act({ action: 'attach', id: 's' })
  await deck.act({ action: 'pick', id: ids[1] })
  await deck.act({ action: 'attach', id: 's' })
  await deck.act({ action: 'closeTab', id: ids[0] })
  say('still here')
  expect(sent).toEqual(['still here'])
})
it('is asked for by the other tab when the one that opened it is closed', async () => {
  const { deck, guests, ids, say } = await twoTabs()
  await deck.act({ action: 'pick', id: ids[0] })
  await deck.act({ action: 'attach', id: 's' })
  // The window keeps the same terminal for both tabs: the second never opens it itself.
  await deck.act({ action: 'pick', id: ids[1] })
  await deck.act({ action: 'closeTab', id: ids[0] })
  expect(guests[1].sent).toEqual([{ action: 'attach', id: 's' }])
  terminalDrawn('s')
  say('still here')
  // In one piece: cleared on its own, the terminal would be empty until the text comes.
  expect(sent).toEqual(['\u001bcstill here'])
})
it('shows the text of a Director once when two tabs of it have the terminal open', async () => {
  const { deck, ids, say } = await twoTabs()
  for (const id of ids) {
    await deck.act({ action: 'pick', id })
    await deck.act({ action: 'attach', id: 's' })
  }
  say('once')
  terminalDrawn('s')
  await settle()
  expect(sent).toEqual(['once'])
})

const sizes = (g: Guest) => g.sent.filter((c) => c.action === 'size')
it('tells the other computer what fits here again after the line broke', async () => {
  const { deck, guests, ids } = await twoTabs()
  guests.forEach((g) => (g.info.rights = 'full'))
  await deck.act({ action: 'pick', id: ids[0] })
  guests[0].on.changed(true)
  await deck.act({ action: 'size', id: 's', x: 90, y: 30 })
  expect(sizes(guests[0])).toHaveLength(1)
  guests[0].info.state = 'lost'
  guests[0].on.changed(false)
  guests[0].info.state = 'live'
  guests[0].on.changed(true)
  expect(sizes(guests[0]).slice(1)).toEqual([{ action: 'size', id: 's', x: 90, y: 30 }])
})
it('says no size while it may only look, and what fits here when it may write again', async () => {
  const { deck, guests, ids } = await twoTabs()
  const [g] = guests
  const may = (rights: 'full' | 'view') => {
    g.info.rights = rights
    g.on.changed(false)
  }
  may('full')
  await deck.act({ action: 'pick', id: ids[0] })
  const fits = (x: number, y: number) => deck.act({ action: 'size', id: 's', x, y })
  await fits(90, 30)
  may('view')
  await fits(80, 30)
  expect(sizes(g)).toHaveLength(1)
  may('full')
  expect(sizes(g).slice(1)).toEqual([{ action: 'size', id: 's', x: 80, y: 30 }])
  // It keeps the size meanwhile: one that was hidden since is said too.
  may('view')
  await fits(0, 0)
  expect(sizes(g)).toHaveLength(2)
  may('full')
  expect(sizes(g).slice(2)).toEqual([{ action: 'size', id: 's', x: 0, y: 0 }])
})
it('says again what was refused before it heard that it may only look', async () => {
  const { deck, guests, ids } = await twoTabs()
  const [g] = guests
  g.info.rights = 'full'
  await deck.act({ action: 'pick', id: ids[0] })
  const fits = (x: number, y: number) => deck.act({ action: 'size', id: 's', x, y })
  const refused = async (x: number, y: number) => {
    fake.wait = () => Promise.reject(new Error('It may only look'))
    await fits(x, y)
    fake.wait = undefined
  }
  await fits(90, 30)
  // Hidden meanwhile, with and without another size before it.
  await refused(0, 0)
  g.on.changed(false)
  await settle()
  const hidden = { action: 'size', id: 's', x: 0, y: 0 }
  expect(sizes(g).slice(1)).toEqual([hidden, hidden])
  await fits(90, 30)
  await refused(80, 30)
  await fits(0, 0)
  expect(sizes(g).slice(5)).toEqual([hidden])
})
it('asks for many terminals in turns after a break, and says only the sizes of those it shows', async () => {
  const { deck, guests, ids } = await twoTabs()
  const [g] = guests
  g.info.rights = 'full'
  await deck.act({ action: 'pick', id: ids[0] })
  const all = Array.from({ length: 100 }, (_, i) => `t${i}`)
  g.on.view({ board: { nodes: [] }, screens: all } as unknown as View)
  for (const id of all) {
    await deck.act({ action: 'attach', id })
    await deck.act({ action: 'size', id, x: 90, y: 30 })
    if (id !== 't99') {
      await deck.act({ action: 'size', id, x: 0, y: 0 })
    }
  }
  g.info.state = 'lost'
  g.on.changed(false)
  g.sent.length = 0
  let most = 0
  let open = 0
  fake.wait = async () => {
    most = Math.max(most, ++open)
    await settle()
    open--
  }
  g.info.state = 'live'
  g.on.changed(true)
  for (let i = 0; i < 20; i++) {
    await settle()
  }
  fake.wait = undefined
  expect(sizes(g)).toEqual([{ action: 'size', id: 't99', x: 90, y: 30 }])
  expect(g.sent.filter((c) => c.action === 'attach')).toHaveLength(100)
  expect(most).toBeLessThan(32)
})
it('tells the other computer that its terminal left the window, also from another tab', async () => {
  const { deck, guests, ids } = await twoTabs()
  guests.forEach((g) => (g.info.rights = 'full'))
  await deck.act({ action: 'pick', id: ids[0] })
  await deck.act({ action: 'size', id: 's', x: 90, y: 30 })
  await deck.act({ action: 'pick', id: 'here' })
  await deck.act({ action: 'size', id: 's', x: 0, y: 0 })
  expect(sizes(guests[0]).at(-1)).toEqual({ action: 'size', id: 's', x: 0, y: 0 })
})
it('gives a program and every window that shows it the size that fits all, one that left counts no more', async () => {
  const got: Command[] = []
  const send = (c: Command, sized?: () => void) => (got.push(c), sized?.())
  const guard = { send, redraw() {} } as never
  const node = { id: 'm', screen: 'm', messages: [] } as unknown as Chat
  const port = programPort('m', guard, screenTail(), node)
  const entry = { view: { board: { nodes: [node] } } } as never
  let there = ''
  const guest = (c: Partial<Command>) =>
    remoteTerminal({ action: 'size', id: 'm', ...c }, entry, 'laptop', (_, text) => (there += text))
  await terminalCommand({ action: 'size', id: 'm', x: 150, y: 50 }, win, node)
  await terminalCommand({ action: 'attach', id: 'm' }, win, node)
  await guest({ x: 90, y: 30 })
  await guest({ action: 'attach' })
  port.write('box')
  terminalDrawn('m')
  expect(there).toBe(`${sizeSign([90, 30])}box`)
  expect(sent.join('')).toContain(`${sizeSign([90, 30])}box`)
  unwatchTerminals('laptop')
  terminalDrawn('m')
  expect(got.slice(-2).map(({ x, y }) => [x, y])).toEqual([
    [90, 30],
    [150, 50]
  ])
  expect(sent.join('')).toContain(sizeSign([150, 50]))
  port.close()
})
it('keeps the size when a window that is behind gets the text anew', () => {
  openTerminal(win, 'cut')
  toTerminal('cut', 'first')
  toTerminal('cut', sizeSign([90, 30]))
  toTerminal('cut', 'x\n'.repeat(5e6))
  terminalDrawn('cut')
  expect(sent.at(-1)!.slice(0, 40)).toContain(`\u001bc${sizeSign([90, 30])}`)
})
/** An agent's program, and a window on another computer that shows it. */
function shared(key: string) {
  const got: Command[] = []
  const send = (c: Command, sized?: () => void) => (got.push(c), sized?.())
  const guard = { send, redraw() {} } as never
  const node = { id: key, screen: key, messages: [] } as unknown as Chat
  const port = programPort(key, guard, screenTail(), node)
  const entry = { view: { board: { nodes: [node] } } } as never
  const guest = (x: number, y: number) =>
    remoteTerminal({ action: 'size', id: key, x, y }, entry, `guest-${key}`, () => undefined)
  const home = (x: number, y: number) =>
    terminalCommand({ action: 'size', id: key, x, y }, win, node)
  return { port, guest, home, program: () => got.map(({ x, y }) => [x, y]) }
}
it('gives a window that may only look no say in the size, and its say back with its rights', async () => {
  const { port, guest, home, program } = shared('looks')
  await home(200, 60)
  await guest(40, 20)
  expect(program().at(-1)).toEqual([40, 20])
  guestSizes('guest-looks', false)
  expect(program().at(-1)).toEqual([200, 60])
  await home(180, 50)
  expect(program().at(-1)).toEqual([180, 50])
  // One of version 1.2.0 does not say its size again.
  guestSizes('guest-looks', true)
  expect(program().at(-1)).toEqual([40, 20])
  port.close()
})
it('gives a program few sizes, and the last one, when another computer sends many', async () => {
  vi.useFakeTimers()
  const { port, guest, program } = shared('flood')
  const before = program().length
  for (let i = 0; i < 500; i++) {
    await guest(40 + (i % 100), 20)
  }
  expect(program().slice(before)).toHaveLength(1)
  vi.advanceTimersByTime(1000)
  expect(program().slice(before)).toEqual([
    [40, 20],
    [139, 20]
  ])
  vi.useRealTimers()
  port.close()
})
it('says that a window has its own size again when the program ended', async () => {
  const { port, guest, home } = shared('ended')
  expect(await home(150, 50)).toBe(undefined)
  port.close()
  expect([await home(90, 30), await guest(80, 30)]).toEqual(['own', 'own'])
})
