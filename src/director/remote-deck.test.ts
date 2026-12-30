// Between the window and the workspace: what stays on this computer, and what is remembered here.
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { View } from './shared'

const made = vi.hoisted(() => ({ root: '', links: [] as any[], hooks: undefined as any }))
vi.mock('./runtime', () => ({
  get root() {
    return made.root
  }
}))
made.root = mkdtempSync(join(tmpdir(), 'remote-deck-test-'))
vi.mock('./safe-key', () => ({
  gap: () => undefined,
  seal: (text: string) => Buffer.from(text).toString('base64'),
  open: (sealed: string) => Buffer.from(sealed, 'base64').toString()
}))
vi.mock('./remote-guest', () => ({
  remoteGuest: (peer: unknown, secret: unknown, _key: unknown, _name: unknown, on: unknown) => {
    const link = {
      peer,
      secret,
      on,
      info: { name: '', address: 'h', state: 'connecting', reached: false, rights: 'view' },
      send: vi.fn(async () => undefined),
      password: vi.fn(),
      close: vi.fn()
    }
    made.links.push(link)
    return link
  }
}))
vi.mock('./remote-host', () => ({
  remoteHost: (hooks: unknown) => ({
    hooks: (made.hooks = hooks),
    start: () => undefined,
    state: () => undefined,
    runs: () => [],
    stop: () => undefined
  })
}))
vi.mock('./remote-gate', () => ({ firewallGate: () => ({ note: () => undefined }) }))
vi.mock('./tab-state', () => ({ renderView: () => undefined }))
vi.mock('./terminal', () => ({ openLink: () => undefined }))
vi.mock('./program-io', () => ({ remoteTerminal: vi.fn(), unwatchTerminals: vi.fn() }))
vi.mock('./terminal-feed', () => ({ openTerminal: vi.fn(), toTerminal: vi.fn() }))

import { remoteDeck } from './remote-deck'
import { toTerminal } from './terminal-feed'
import { fileWork } from './file-writer'

const link = `director://192.168.1.20:5000/${'a'.repeat(12)}#${'f'.repeat(43)}.${'s'.repeat(22)}`
function start() {
  const desk = { act: vi.fn(async () => undefined), show: vi.fn(), find: vi.fn() }
  const deck = remoteDeck({} as BrowserWindow)
  deck.bind({ ...desk, current: () => 'run-1', quotas: () => undefined as never, relay: () => '' })
  const view = () =>
    deck.decorate({ board: { nodes: [], areas: [], run: 'run-1' }, tabs: [] } as unknown as View)
  return { deck, desk, view }
}

describe('a computer that trusts this one', () => {
  it('is remembered, opened again without a link, and forgotten', async () => {
    const t = start()
    await t.deck.act({ action: 'remoteOpen', text: link })
    expect(t.view().computers).toEqual([])
    const first = made.links.at(-1)
    first.on.trusted()
    const [computer] = t.view().computers!
    expect(computer).toMatchObject({ id: 'f'.repeat(43), address: '192.168.1.20' })

    // The password goes to that connection and to nothing else here.
    const bytes = new TextEncoder().encode('correct horse battery')
    await t.deck.act({ action: 'remotePassword', id: t.view().board.run, bytes })
    expect(first.password).toHaveBeenCalledWith(bytes)
    expect(first.send).not.toHaveBeenCalled()
    expect(t.desk.act).not.toHaveBeenCalled()
    const stray = new TextEncoder().encode('correct horse battery')
    await expect(
      t.deck.act({ action: 'remotePassword', id: 'run-1', bytes: stray })
    ).rejects.toThrow(/^No password is asked for right now\.$/)
    expect([...stray].every((b) => b === 0)).toBe(true)

    // Open: the tab that is there. Once it ended, a new connection with no link.
    await t.deck.act({ action: 'remoteComputer', id: computer.id })
    expect(made.links.at(-1)).toBe(first)
    first.info.state = 'ended'
    await t.deck.act({ action: 'remoteComputer', id: computer.id })
    const second = made.links.at(-1)
    expect(second).not.toBe(first)
    expect(second.secret).toBeUndefined()
    expect(second.peer).toMatchObject({ host: '192.168.1.20', share: 'a'.repeat(12) })

    await t.deck.act({ action: 'remoteForget', id: computer.id })
    expect(second.close).toHaveBeenCalled()
    expect(t.view().computers).toEqual([])
    expect(t.view().remote).toBeUndefined()
  })
  it('asks for no link again after this computer restarted', async () => {
    const t = start()
    await t.deck.act({ action: 'remoteOpen', text: link })
    made.links.at(-1).on.trusted()
    made.links.at(-1).info.admitted = true
    made.links.at(-1).on.changed(true)
    await fileWork(join(made.root, 'remote-guest.json'), async () => {})
    const before = made.links.length
    const after = start()
    expect(made.links.length).toBeGreaterThan(before)
    expect(made.links.at(-1).secret).toBeUndefined()
    expect(after.view().computers).toMatchObject([{ id: 'f'.repeat(43) }])
  })
  it('keeps what the other computer says about its own computers out of this window', async () => {
    const t = start()
    await t.deck.act({ action: 'remoteOpen', text: link })
    made.links.at(-1).on.view({
      board: { nodes: [], areas: [], run: 'x' },
      computers: [{ id: 'theirs', name: 'Theirs', address: 'x' }],
      keyGap: 'theirs',
      version: 'theirs'
    })
    expect(t.view().version).toBeUndefined()
    expect(t.view().computers!.map((c) => c.id)).not.toContain('theirs')
    expect(t.view().keyGap).toBeUndefined()
  })
  it('takes only what a view may have, and comes back only where it was let in', async () => {
    const t = start()
    await t.deck.act({ action: 'remoteOpen', text: link.replace('fff', 'ffe') })
    const strange = made.links.at(-1)
    expect(t.view().remote?.first).toBe(true)
    // That it asks for a password makes it no computer we know.
    strange.on.trusted()
    await t.deck.act({ action: 'remoteOpen', text: link.replace('fff', 'ffe') })
    expect(t.view().remote?.first).toBe(true)
    await fileWork(join(made.root, 'remote-guest.json'), async () => {})
    const again = () => {
      const before = made.links.length
      start()
      return made.links.slice(before).map((l) => l.peer.fingerprint)
    }
    expect(again()).not.toContain(strange.peer.fingerprint)
    Object.assign(strange.info, { state: 'live', name: 'There' })
    strange.on.changed(true)
    await fileWork(join(made.root, 'remote-guest.json'), async () => {})
    expect(again()).not.toContain(strange.peer.fingerprint)
    // Nor does its welcome alone: only a password that was taken there.
    const first = async () => {
      await t.deck.act({ action: 'remoteOpen', text: link.replace('fff', 'ffe') })
      return t.view().remote?.first
    }
    expect(await first()).toBe(true)
    strange.info.admitted = true
    strange.on.changed(true)
    expect(await first()).toBe(false)
    await fileWork(join(made.root, 'remote-guest.json'), async () => {})
    expect(again()).toContain(strange.peer.fingerprint)
  })
})
it('that a guest types is told to the Director it is connected to, not to the tab in front', async () => {
  const t = start()
  const act = vi.fn(async () => undefined)
  t.desk.find.mockImplementation((run: string) => (run === 'run-2' ? { act } : undefined))
  await made.hooks.run('run-2', { action: 'typing', id: 'n1' }, 'remote:x', () => undefined)
  expect(act).toHaveBeenCalledWith({ action: 'typing', id: 'n1' })
  expect(t.desk.act).not.toHaveBeenCalled()
})
it('leaves the last screen of a terminal until its new text is there', async () => {
  const t = start()
  await t.deck.act({ action: 'remoteOpen', text: link })
  const { on, info, send } = made.links.at(-1)
  await t.deck.act({ action: 'attach', id: 's1' })
  vi.mocked(toTerminal).mockClear()
  info.state = 'live'
  on.changed(true)
  expect(send).toHaveBeenLastCalledWith({ action: 'attach', id: 's1' })
  expect(toTerminal).not.toHaveBeenCalled()
  on.term('s1', 'new text')
  on.term('s1', ' and more')
  expect(vi.mocked(toTerminal).mock.calls).toEqual([
    ['s1', '\u001bcnew text'],
    ['s1', ' and more']
  ])
})
it('marks a tab as at work over a short break only', async () => {
  const t = start()
  await t.deck.act({ action: 'remoteOpen', text: link })
  const { on, info } = made.links.at(-1)
  const mark = () => t.view().tabs?.at(-1)?.state
  Object.assign(info, { state: 'live', since: Date.now() })
  on.view({ board: { nodes: [{ id: 'n', state: 'Working' }], areas: [], run: 'r' } })
  expect(mark()).toBe('Working')
  Object.assign(info, { state: 'lost', since: Date.now() })
  expect(mark()).toBe('Working')
  info.since = Date.now() - 16000
  expect(mark()).toBe('Idle')
  Object.assign(info, { state: 'password', since: Date.now() })
  expect(mark()).toBe('Idle')
})

it('hands every question about this computer to it, and gives its answer back', async () => {
  const { READS } = await import('./remote-rules')
  const { deck, desk } = start()
  desk.act.mockImplementation((async (c: { action: string }) => `answer to ${c.action}`) as never)
  for (const action of READS) expect(await deck.act({ action }), action).toBe(`answer to ${action}`)
})
