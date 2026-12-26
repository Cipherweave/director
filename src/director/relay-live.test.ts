// Sharing through a relay that runs somewhere: the real home side, the real laptop side.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdtempSync } from 'node:fs'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = vi.hoisted(() => ({ root: '' }))
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  }
}))
dir.root = mkdtempSync(join(tmpdir(), 'remote-relay-'))

import { remoteHost } from './remote-host'
import { remoteGuest } from './remote-guest'
import { relayGuest, relayUrl } from './relay-line'
import * as wire from './remote-wire'
import type { Command, View } from './shared'

const until = async (check: () => unknown, ms = 8000) => {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}
const closing: (() => void)[] = []
afterEach(() => {
  closing.splice(0).forEach((close) => close())
})
async function start(more: Partial<Command> = {}) {
  const name = process.env.RELAY_TRIAL!
  const audit: string[] = []
  const ran: Command[] = []
  const host = remoteHost(
    {
      changed: () => undefined,
      audit: (line) => audit.push(line),
      left: () => undefined,
      run: async (_run, c) => {
        ran.push(c)
        return `answer to ${c.text}`
      }
    },
    undefined,
    () => name
  )
  closing.push(() => host.stop())
  await host.act(
    { action: 'shareStart', text: 'relay', force: true, write: true, ...more },
    'run-1'
  )
  const link = () => wire.parseLink(host.state('run-1').link!)
  return { host, audit, ran, link }
}
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
function laptop(
  { secret, ...peer }: wire.Peer & { secret?: string },
  name = 'Laptop',
  key = newKey()
) {
  const views: View[] = []
  const g = remoteGuest(peer, secret, key, name, {
    view: (v) => views.push(v),
    term: () => undefined,
    changed: () => undefined
  })
  closing.push(() => g.close())
  return Object.assign(g, { views })
}
const PASSWORD = 'correct horse battery'
async function signIn(g: ReturnType<typeof laptop>) {
  await until(() => g.info.state === 'password')
  g.password(new TextEncoder().encode(PASSWORD))
  await until(() => g.info.state === 'live')
}
/** The person at home types the code the laptop shows, and allows it. */
async function letIn(
  t: Awaited<ReturnType<typeof start>>,
  g: ReturnType<typeof laptop>,
  text = 'once'
) {
  const state = () => t.host.state('run-1')
  await until(() => g.info.state === 'waiting' && state().asking, 20000)
  const id = state().asking!.device
  await t.host.act({ action: 'shareCode', id, text: g.info.code }, 'run-1')
  await t.host.act({ action: 'shareAnswer', id, text, write: true }, 'run-1')
  if (text === 'trust') {
    await signIn(g)
  }
  await until(() => g.info.state === 'live')
}

const note = (t: string) =>
  process.env.RELAY_NOTES && appendFileSync(process.env.RELAY_NOTES, t + '\n')
// Against a relay that already runs: RELAY_TRIAL=<its address>. Without one there is nothing to try.
describe.skipIf(!process.env.RELAY_TRIAL)('the relay itself, wherever it runs', () => {
  it('carries a whole visit', async () => {
    const t = await start()
    expect(t.host.state('run-1')).toMatchObject({ address: 'relay', reach: 'open' })
    const nodes = Array.from({ length: 11774 }, (_, i) => ({
      id: 'n' + i,
      name: 'Agent ' + i,
      agent: 'claude',
      state: 'Idle',
      line: randomBytes(300).toString('hex')
    }))
    let turn = 0
    const now = () =>
      ({
        board: {
          nodes: [{ ...nodes[0], line: `turn ${turn}` }, ...nodes.slice(1)],
          areas: [],
          run: 'run-1'
        },
        folder: '/f'
      }) as unknown as View
    t.host.publish('run-1', now)
    const g = laptop(t.link())
    let at = performance.now()
    await letIn(t, g)
    note(`let in ${Math.round(performance.now() - at)} ms`)
    at = performance.now()
    await until(() => g.views.length, 60000)
    note(`first view of ${nodes.length} agents ${Math.round(performance.now() - at)} ms`)
    expect(g.views.at(-1)!.board.nodes).toHaveLength(nodes.length)
    const times: number[] = []
    for (let i = 0; i < 20; i++) {
      at = performance.now()
      expect(await g.send({ action: 'send', id: 'n1', text: 'hello ' + i })).toBe(
        'answer to hello ' + i
      )
      times.push(performance.now() - at)
    }
    times.sort((a, b) => a - b)
    note(
      `command and answer, middle ${times[10].toFixed(1)} ms, longest ${times[19].toFixed(1)} ms`
    )
    turn = 7
    at = performance.now()
    t.host.publish('run-1', now)
    await until(() => (g.views.at(-1)!.board.nodes[0] as { line?: string }).line === 'turn 7')
    note(`a change arrives after ${Math.round(performance.now() - at)} ms`)
    const bytes = new Uint8Array(randomBytes(3000000))
    at = performance.now()
    await g.send({ action: 'attachment', id: 's', bytes, name: 'a.png' })
    note(`3 MB file ${Math.round(performance.now() - at)} ms`)
    expect(Buffer.from(t.ran.at(-1)!.bytes!).equals(Buffer.from(bytes))).toBe(true)
    t.host.cut()
    await until(() => g.info.state === 'lost')
    at = performance.now()
    await until(() => g.info.state === 'live', 30000)
    note(`back after a break ${Math.round(performance.now() - at)} ms`)
    await t.host.act({ action: 'shareStop' }, 'run-1')
    await until(() => g.info.state === 'ended')
  }, 120000)
  it('stays with a quiet line, over its own sleep', async () => {
    const t = await start()
    const g = laptop(t.link())
    await letIn(t, g)
    const lost: string[] = []
    const watch = setInterval(() => g.info.state !== 'live' && lost.push(g.info.state), 50)
    await new Promise((r) => setTimeout(r, 40000))
    clearInterval(watch)
    expect(lost).toEqual([])
    expect(await g.send({ action: 'send', id: 'n1', text: 'still' })).toBe('answer to still')
  }, 70000)
  it('refuses a room nobody is in, a page, and nonsense', async () => {
    const http =
      (process.env.RELAY_TRIAL!.startsWith('127.') ? 'http://' : 'https://') +
      process.env.RELAY_TRIAL
    expect((await fetch(http)).status).toBe(404)
    await expect(
      relayGuest({ url: relayUrl(process.env.RELAY_TRIAL!), room: 'r'.repeat(43) })
    ).rejects.toThrow('not connected to the relay')
  })
})
