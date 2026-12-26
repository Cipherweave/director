// What a connected computer is told of the view: whole once and packed, then only what changed.
import { expect, it, vi } from 'vitest'
import { gzipSync } from 'node:zlib'
import { newConn, publishView, type Conn, type Line, type Share } from './remote-admit'
import { LARGEST, VALUES, remoteView, tellView, unpackView, valuesIn } from './remote-view'
import { cleanView } from './remote-rules'
import { workingTeam } from './fixtures/working-team'
import type { View } from './shared'

vi.mock('./runtime', () => ({ root: '/nowhere' }))
const until = async (check: () => unknown) => {
  for (const end = Date.now() + 8000; !check();) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise((r) => setTimeout(r, 10))
  }
}
function computer(share: Share) {
  const sent: (string | Uint8Array)[] = []
  let seen: View | undefined
  let lost = 0
  const take = remoteView(
    (v) => (seen = v),
    () => lost++
  )
  const line = {
    OPEN: 1,
    readyState: 1,
    bufferedAmount: 0,
    send(data: string | Uint8Array) {
      sent.push(data)
      take(JSON.parse(typeof data === 'string' ? data : unpackView(data).toString()))
    },
    close: () => undefined,
    terminate: () => undefined,
    on: () => undefined
  }
  const c: Conn = newConn(line as Line, '', false)
  c.live = true
  share.conns.add(c)
  const size = () => sent.reduce((n, d) => n + d.length, 0)
  return { c, line, sent, size, seen: () => seen, lost: () => lost, take }
}
const shared = () => ({ id: 's', run: 'r', conns: new Set() }) as unknown as Share
const plain = (v: unknown) => JSON.parse(JSON.stringify(v))

it('sends a large view packed and once; a change after it is a few letters', async () => {
  const share = shared()
  const one = computer(share)
  const full = workingTeam()
  const view = () => cleanView(full)
  const open = new Map([['s', share]])
  publishView(share, view, open)
  await until(() => one.seen())
  expect(plain(one.seen())).toEqual(plain(view()))
  expect(one.sent).toHaveLength(1)
  expect(one.sent[0]).toBeInstanceOf(Uint8Array)
  const whole = JSON.stringify(view()).length
  expect(one.size()).toBeLessThan(whole / 2)
  const before = one.size()
  full.board.nodes[3].name = 'Another name'
  await until(() => !share.timer)
  publishView(share, view, open)
  await until(() => one.sent.length === 2)
  expect(plain(one.seen())).toEqual(plain(view()))
  expect(one.size() - before).toBeLessThan(400)
  // Somebody who comes later gets it whole; nobody else is told anything again.
  const two = computer(share)
  tellView(share, two.c)
  await until(() => two.seen())
  expect(plain(two.seen())).toEqual(plain(view()))
  expect(one.sent).toHaveLength(2)
})
it('makes no view while nobody is connected, and the newest one for who comes next', async () => {
  const share = shared()
  const open = new Map([['s', share]])
  const full = workingTeam()
  const view = vi.fn(() => cleanView(full))
  for (let i = 0; i < 20; i++) {
    publishView(share, view, open)
  }
  expect(view).not.toHaveBeenCalled()
  expect(share.timer).toBeUndefined()
  full.board.nodes[3].name = 'Newest name'
  // As remote-host.ts does it for one that joins.
  const one = computer(share)
  share.view ??= share.make?.()
  tellView(share, one.c)
  await until(() => one.seen())
  expect(plain(one.seen())).toEqual(plain(cleanView(full)))
  full.board.nodes[3].name = 'Newer still'
  publishView(share, view, open)
  await until(() => one.seen()?.board.nodes[3].name === 'Newer still')
  // The last one leaves: what was made for it is let go, and nothing goes on for nobody.
  const made = view.mock.calls.length
  share.conns.delete(one.c)
  publishView(share, view, open)
  await new Promise((r) => setTimeout(r, 200))
  publishView(share, view, open)
  expect(view.mock.calls.length).toBe(made)
  expect(share.view).toBeUndefined()
})

it('tells a slow computer nothing until it can take it, and then all in one', async () => {
  const share = shared()
  const slow = computer(share)
  const view = (folder: string) => ({ board: { nodes: [], areas: [] }, folder }) as unknown as View
  share.view = view('/1')
  tellView(share, slow.c)
  slow.line.bufferedAmount = 5000000
  for (const folder of ['/2', '/3', '/4']) {
    share.view = view(folder)
    tellView(share, slow.c)
  }
  expect(slow.seen()?.folder).toBe('/1')
  slow.line.bufferedAmount = 0
  await until(() => slow.seen()?.folder === '/4')
  expect(slow.sent).toHaveLength(2)
})
it('begins anew when the password is asked for while a view is being packed', async () => {
  const share = shared()
  const one = computer(share)
  share.view = cleanView(workingTeam())
  tellView(share, one.c)
  one.c.live = false
  await until(() => !one.c.telling)
  expect(one.sent).toHaveLength(0)
  one.c.live = true
  tellView(share, one.c)
  await until(() => one.seen())
  expect(one.lost()).toBe(0)
})
it('takes nothing false: a missing part, a view that is none, a packed one without end', () => {
  const one = computer(shared())
  one.take({ from: 0, sent: 1, steps: [[['board'], { nodes: [] }]] })
  one.take({ from: 5, sent: 6, steps: [] })
  expect(one.lost()).toBe(1)
  const other = computer(shared())
  expect(() => other.take({ from: 0, sent: 1, steps: [[['folder'], '/']] })).toThrow('Not a view')
  expect(() => other.take({ from: 0, sent: 2, steps: 'x' })).toThrow()
  for (const key of ['__proto__', 'constructor']) {
    try {
      other.take({ from: 0, sent: 9, steps: [[[key, 'polluted'], 'yes']] })
    } catch {
      // Refused is as good.
    }
  }
  expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  expect((Object as unknown as Record<string, unknown>).polluted).toBeUndefined()
  expect(() => unpackView(gzipSync(Buffer.alloc(LARGEST + 1)))).toThrow()
})

it('counts what a message holds before anything is made of it', () => {
  const count = (text: string) => valuesIn(Buffer.from(text))
  expect(count(JSON.stringify({ a: ['x', { b: '"[[{,\\\\' }], c: 1 }))).toBeLessThan(12)
  expect(count(JSON.stringify(['\\', '\\"', 'é"']))).toBe(6)
  expect(() => count('['.repeat(300) + ']'.repeat(300))).toThrow('Too much')
  expect(() => count(`[${'[],'.repeat(VALUES)}0]`)).toThrow('Too much')
  expect(() => count('["\\"')).toThrow('Not a message')
})
