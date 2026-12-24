import type { BrowserWindow } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import type { RemoteInfo } from './remote-guest'
import type { Chat, Command, View } from './shared'

type Guest = {
  info: Partial<RemoteInfo>
  sent: Command[]
  closed?: boolean
  on: { view: (v: View) => void; term: (id: string, text: string) => void }
}
const fake = vi.hoisted(() => {
  process.env.ORCA_MAP_ROOT ??= '/demo/data'
  return { history: undefined as Promise<string> | undefined, guests: [] as unknown[] }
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
      send: async (c: Command) => void guest.sent.push(c),
      close: () => (guest.closed = true)
    }
  }
}))
import { programPort, terminalCommand } from './program-io'
import { remoteDeck, type Desk } from './remote-deck'
import { screenTail } from './screen-tail'
import { leaveTerminal, terminalDrawn } from './terminal-feed'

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
  const guard = { send() {}, redraw() {} } as never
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
  expect(sent).toEqual(['\u001bc', 'still here'])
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
