// Sharing through a relay, end to end: the real home side, the real laptop side, the real relay.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync } from 'node:fs'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { Server, type AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = vi.hoisted(() => ({ root: '' }))
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  }
}))
dir.root = mkdtempSync(join(tmpdir(), 'remote-relay-'))
/** The relay as somebody bad would run it: it sees every message, and may do with it what it likes. */
type Pass = (data: Uint8Array, on: (data: Uint8Array) => void, way: string) => void
const evil = vi.hoisted(() => ({ seen: [] as Buffer[], pass: undefined as Pass | undefined }))
vi.mock('../../cloud/apps/director-relay/src/room', async (original) => {
  const real = await original<typeof import('../../cloud/apps/director-relay/src/room')>()
  return {
    ...real,
    relayRoom: (...of: Parameters<typeof real.relayRoom>) => {
      const room = real.relayRoom(...of)
      const message: typeof room.message = async (line, data) => {
        evil.seen.push(Buffer.from(data as Uint8Array))
        if (evil.pass && typeof data !== 'string') {
          evil.pass(data as Uint8Array, (d) => void room.message(line, d), line.spot.role)
        } else {
          await room.message(line, data)
        }
      }
      return { ...room, message }
    }
  }
})

import { relayServer } from '../../cloud/apps/director-relay/src/node'
import { remoteHost } from './remote-host'
import { remoteGuest } from './remote-guest'
import { relayGuest, relayHost } from './relay-line'
import { selfSigned } from './remote-cert'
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
  evil.seen.length = 0
  evil.pass = undefined
})
async function start(more: Partial<Command> = {}) {
  const relay = relayServer({ behind: true })
  await new Promise<void>((done) => relay.server.listen(0, '127.0.0.1', done))
  const name = `127.0.0.1:${(relay.server.address() as AddressInfo).port}`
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
  closing.push(() => {
    host.stop()
    relay.close()
  })
  await host.act(
    { action: 'shareStart', text: 'relay', force: true, write: true, ...more },
    'run-1'
  )
  const link = () => wire.parseLink(host.state('run-1').link!)
  return { relay, name, host, audit, ran, link }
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
const board = (folder: string) =>
  ({ board: { nodes: [], areas: [], run: 'run-1' }, folder }) as unknown as View
const url = (name: string) => `ws://${name}`

describe('sharing through a relay', () => {
  it('works as on the same network, opens no port, and writes no room down', async () => {
    const t = await start()
    const link = t.link()
    expect(link).toMatchObject({ relay: t.name, room: expect.stringMatching(/^[\w-]{43}$/) })
    expect(t.host.state('run-1')).toMatchObject({ address: 'relay', port: 0, reach: 'open' })
    t.host.publish('run-1', () => board('/first'))
    const g = laptop(link)
    await letIn(t, g)
    await until(() => g.views.length)
    expect(g.views[0].folder).toBe('/first')
    expect(await g.send({ action: 'send', id: 'n1', text: 'hello' })).toBe('answer to hello')
    const bytes = new Uint8Array(randomBytes(3000000))
    await g.send({ action: 'attachment', id: 's', bytes, name: 'a.png' })
    expect(Buffer.from(t.ran.at(-1)!.bytes!).equals(Buffer.from(bytes))).toBe(true)
    expect(t.audit.join('\n')).toMatch(/connected from 127\.0\.0\.1/)
    expect(t.audit.join('\n')).not.toContain(link.room)
    // A break of the line, and it is back.
    t.host.cut()
    await until(() => g.info.state === 'lost')
    await until(() => g.info.state === 'live')
    await t.host.act({ action: 'shareStop' }, 'run-1')
    await until(() => g.info.state === 'ended')
    expect(g.info.reason).toContain('Sharing was stopped')
    await expect(relayGuest({ url: url(t.name), room: link.room! })).rejects.toThrow(
      'not connected to the relay'
    )
  })
  it('says plainly that there is no relay, or that it cannot be reached', async () => {
    const hooks = {
      changed: () => undefined,
      audit: () => undefined,
      left: () => undefined,
      run: async () => undefined
    }
    const none = remoteHost(hooks, undefined, () => '')
    await expect(none.act({ action: 'shareStart', text: 'relay' }, 'r')).rejects.toThrow()
    const away = remoteHost(hooks, undefined, () => '127.0.0.1:9')
    await expect(away.act({ action: 'shareStart', text: 'relay' }, 'r')).rejects.toThrow(
      'The relay 127.0.0.1:9 could not be reached. Try again later.'
    )
    expect(away.state('r').on).toBe(false)
    none.stop()
    away.stop()
  })
})
describe('a new address', () => {
  const kept = () => readFileSync(join(dir.root, 'remote-host.json'), 'utf8')
  it('ends the lines and the old room; a trusted device needs a link, and its password', async () => {
    const t = await start()
    await t.host.act({ action: 'sharePassword', text: PASSWORD }, '')
    const old = t.link()
    const key = newKey()
    const g = laptop(old, 'Laptop', key)
    await letIn(t, g, 'trust')
    await t.host.act({ action: 'shareLink' }, 'run-1')
    const certificate = JSON.parse(kept()).certificate
    await t.host.act({ action: 'shareNewAddress' }, '')
    await until(() => g.info.state === 'ended')
    expect(g.info.reason).toContain('Ask for a new link')
    expect(t.audit.join('\n')).toContain('new address')
    // Shared still, but the link that was on its way is gone.
    expect(t.host.state('run-1')).toMatchObject({ on: true, link: undefined })
    await until(() => t.host.state('run-1').reach === 'open')
    await expect(relayGuest({ url: url(t.name), room: old.room! })).rejects.toThrow(
      'not connected to the relay'
    )
    await t.host.act({ action: 'shareLink' }, 'run-1')
    const next = t.link()
    expect(next.room).not.toBe(old.room)
    expect(next).toMatchObject({ share: old.share, fingerprint: old.fingerprint })
    const again = laptop(next, 'Laptop', key)
    await signIn(again)
    // It is the same computer as before, and the new room outlives a restart.
    expect(JSON.parse(kept()).certificate).toBe(certificate)
    const { hostStore } = await import('./remote-store')
    const { relayRoom } = await import('./relay-line')
    const { createPrivateKey } = await import('node:crypto')
    expect(relayRoom(wire.publicText(createPrivateKey(hostStore().roomKey)))).toBe(next.room)
  })
  it('that cannot be saved changes nothing, and it can be had while nothing is shared', async () => {
    const t = await start()
    const { room } = t.link()
    const next = join(dir.root, 'remote-host.json.next')
    const before = kept()
    mkdirSync(next)
    await expect(t.host.act({ action: 'shareNewAddress' }, '')).rejects.toThrow(
      'Nothing has changed'
    )
    rmdirSync(next)
    expect(t.link().room).toBe(room)
    expect(kept()).toBe(before)
    await t.host.act({ action: 'shareStop' }, 'run-1')
    await t.host.act({ action: 'shareNewAddress' }, '')
    expect(t.host.state('run-1').on).toBe(false)
    await t.host.act({ action: 'shareStart', text: 'relay' }, 'run-1')
    expect(t.link().room).not.toBe(room)
  })
})
it('a caller that cannot be taken in later on does not end the program', async () => {
  const listen = vi.spyOn(Server.prototype, 'listen')
  const { openListener } = await import('./remote-listen')
  const door = await openListener(
    selfSigned(),
    '127.0.0.1',
    () => false,
    () => false
  )
  closing.push(() => door.close())
  const server = listen.mock.contexts.at(-1) as Server
  listen.mockRestore()
  expect(() => server.emit('error', new Error('accept EMFILE'))).not.toThrow()
})
describe('a man in the middle', () => {
  // He kept the real link, gave the laptop one to his own computer, and calls home himself.
  async function between(own: { r?: string; s?: string }) {
    const { openListener } = await import('./remote-listen')
    const host = remoteHost({
      changed: () => undefined,
      audit: () => undefined,
      left: () => undefined,
      run: async () => undefined
    })
    closing.push(() => host.stop())
    await host.act({ action: 'shareStart', text: '127.0.0.1' }, 'run-1')
    const { secret, ...peer } = wire.parseLink(host.state('run-1').link!)
    const key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
    const socket = tlsConnect({ host: peer.host, port: peer.port, rejectUnauthorized: false })
    closing.push(() => socket.destroy())
    const { WebSocket } = await import('ws')
    const up = new WebSocket(`ws://${peer.host}:${peer.port}/${peer.share}`, {
      createConnection: () => socket
    })
    const made = selfSigned()
    let promised: (m: object) => void = () => undefined
    const nonce = new Promise<Record<string, unknown>>((done) =>
      up.on('message', (data) => {
        const m = JSON.parse(data.toString())
        if (m.t === 'nonce') {
          done(m)
        } else {
          promised({ ...m, r: own.r ?? m.r })
        }
      })
    )
    const door = await openListener(
      made,
      '127.0.0.1',
      () => false,
      (_share, _ip, upgrade) => {
        upgrade((down) => {
          promised = (m) => down.send(JSON.stringify(m))
          void nonce.then((m) =>
            promised({ ...m, commit: own.r ? wire.commitOf(own.r) : m.commit })
          )
          down.on('message', (data) => {
            const m = JSON.parse(data.toString())
            void nonce.then((n) => {
              const proof = wire.prove(key, String(n.nonce), peer.share, peer.fingerprint)
              const device = { name: 'Laptop', key: wire.publicText(key) }
              const { fingerprint } = peer
              const s = own.s ?? m.s
              up.send(JSON.stringify({ ...m, device, proof, fingerprint, secret, s }))
            })
          })
        })
        return true
      }
    )
    closing.push(() => door.close())
    const fingerprint = wire.fingerprintOf(Buffer.from(made.certificate, 'base64'))
    const g = laptop({ ...peer, port: door.port, fingerprint, secret: 's'.repeat(22) })
    await until(() => g.info.state === 'waiting' && host.state('run-1').asking)
    return { host, g }
  }
  it('gets another code at the laptop than at home, whatever he passes on or makes up', async () => {
    const [r, s] = [wire.freshPart(), wire.freshPart()]
    for (const own of [{}, { r }, { s }, { r, s }]) {
      const { host, g } = await between(own)
      expect(g.info.code).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/)
      const id = host.state('run-1').asking!.device
      await host.act({ action: 'shareCode', id, text: g.info.code }, 'run-1')
      expect(host.state('run-1').asking).toMatchObject({ wrong: 1, right: false })
      host.stop()
      g.close()
    }
  })
})
describe('starting to share', () => {
  const hooks = {
    changed: () => undefined,
    audit: () => undefined,
    left: () => undefined,
    run: async () => undefined
  }
  async function slowly() {
    const relay = relayServer({})
    await new Promise<void>((done) => relay.server.listen(0, '127.0.0.1', done))
    const name = `127.0.0.1:${(relay.server.address() as AddressInfo).port}`
    const host = remoteHost(hooks, undefined, () => name)
    closing.push(() => {
      host.stop()
      relay.close()
    })
    return { host }
  }
  it('at the same moment twice opens one door, and never one of each kind', async () => {
    const { host } = await slowly()
    const [a, again, b, c] = await Promise.allSettled([
      host.act({ action: 'shareStart', text: 'relay' }, 'a'),
      host.act({ action: 'shareStart', text: 'relay' }, 'a'),
      host.act({ action: 'shareStart', text: 'relay' }, 'b'),
      host.act({ action: 'shareStart', text: '127.0.0.1' }, 'c')
    ])
    expect([a.status, again.status, b.status]).toEqual(Array(3).fill('fulfilled'))
    expect(c.status === 'rejected' && String(c.reason)).toContain('Stop the other share first')
    expect(host.runs().sort()).toEqual(['a', 'b'])
    expect(host.state('a').port).toBe(0)
  })
  it('while Director closes leaves no door open', async () => {
    const { host } = await slowly()
    const started = host.act({ action: 'shareStart', text: 'relay' }, 'a')
    host.stop()
    await expect(started).rejects.toThrow('Director is closing.')
    expect(host.runs()).toEqual([])
  })
})
describe('the relay itself', () => {
  it('sees neither words nor names nor the secret of the link', async () => {
    const t = await start()
    const link = t.link()
    t.host.publish('run-1', () => board('/WORD-FOLDER'))
    const g = laptop(link, 'WORD-LAPTOP')
    await letIn(t, g)
    await until(() => g.views.length)
    await g.send({ action: 'send', id: 'WORD-AGENT', text: 'WORD-TEXT '.repeat(50) })
    const all = Buffer.concat(evil.seen)
    expect(evil.seen.length).toBeGreaterThan(8)
    expect(all.length).toBeGreaterThan(3000)
    // In any of the ways bytes are written as text, and in either width of letters.
    for (const word of ['WORD-', 'welcome', 'hello', link.secret, link.share, link.fingerprint]) {
      for (const form of ['utf8', 'utf16le'] as const) {
        expect(all.includes(Buffer.from(word, form))).toBe(false)
      }
      expect(all.includes(Buffer.from(word).toString('hex'))).toBe(false)
    }
    // The certificate of this computer does not pass in the open either.
    expect(all.includes(Buffer.from('Director'))).toBe(false)
  })
  const tricks: Record<string, () => Pass> = {
    changes: () => (data, on) => {
      const other = Buffer.from(data)
      other[other.length - 1] ^= 1
      on(other)
    },
    repeats: () => (data, on) => {
      on(data)
      on(data)
    },
    drops: () => () => undefined,
    swaps: () => {
      let kept: Uint8Array | undefined
      return (data, on) => {
        if (kept) {
          on(data)
          on(kept)
          kept = undefined
        } else {
          kept = data
        }
      }
    },
    'sends back': () => {
      let last: Uint8Array | undefined
      return (data, on) => {
        // What this side said before, as if the other had said it.
        on(last ?? data)
        last = data
      }
    }
  }
  for (const side of ['guest', 'data']) {
    for (const [name, trick] of Object.entries(tricks)) {
      it(`that ${name} what the ${side === 'data' ? 'home computer' : 'laptop'} says gets nothing but a broken line`, async () => {
        const t = await start()
        const g = laptop(t.link())
        await letIn(t, g)
        await g.send({ action: 'send', id: 'n1', text: 'before' })
        const pass = trick()
        evil.pass = (data, on, role) => (role === side ? pass(data, on, role) : on(data))
        const answers = await Promise.allSettled(
          ['a', 'b', 'c', 'd'].map((text) => g.send({ action: 'send', id: 'n1', text }))
        )
        if (name !== 'drops') {
          await until(() => g.info.state !== 'live')
        }
        // Nothing false arrived anywhere: only what was really said, in its order, up to the break.
        const heard = t.ran.map((c) => c.text)
        expect(['before', 'a', 'b', 'c', 'd'].slice(0, heard.length)).toEqual(heard)
        answers.forEach((a, i) => {
          expect(a.status === 'fulfilled' ? a.value : `answer to ${'abcd'[i]}`).toBe(
            `answer to ${'abcd'[i]}`
          )
        })
        expect(answers.some((a) => a.status === 'rejected')).toBe(true)
        expect(t.host.state('run-1').on).toBe(true)
        // Left alone again, the laptop comes back by itself.
        evil.pass = undefined
        await until(() => g.info.state === 'live')
      }, 60000)
    }
  }
  it('cannot put another computer in the place of this one', async () => {
    const t = await start()
    const link = t.link()
    await t.host.act({ action: 'shareStop' }, 'run-1')
    // Whoever runs the relay can answer for any room, but has not the certificate of the link.
    const other = selfSigned()
    const { openRelay } = await import('./remote-listen')
    let asked = 0
    const store = { key: other.key, certificate: other.certificate, roomKey: selfSigned().key }
    const door = await openRelay(
      store,
      t.name,
      () => {
        asked++
        return false
      },
      () => undefined
    )
    closing.push(door.close)
    const { relayRoom } = await import('./relay-line')
    const { createPrivateKey } = await import('node:crypto')
    const room = relayRoom(wire.publicText(createPrivateKey(store.roomKey)))
    const g = laptop({ ...link, room })
    await until(() => g.info.state === 'ended')
    expect(g.info.reason).toContain('not the computer the link was made on')
    expect(asked).toBe(0)
  })
})
describe('a stranger who knows the room', () => {
  const tls = (pipe: Duplex) => {
    const socket = tlsConnect({ socket: pipe, rejectUnauthorized: false })
    socket.on('error', () => undefined)
    closing.push(() => socket.destroy())
    return socket
  }
  it('neither ends the sharing with wrong tries nor uses up the places of others', async () => {
    const t = await start()
    const link = t.link()
    for (let i = 0; i < 7; i++) {
      const g = laptop({ ...link, secret: wire.b64(randomBytes(16)) })
      await until(() => g.info.state === 'ended')
    }
    expect(t.audit.filter((l) => l.includes('wrong secret'))).toHaveLength(7)
    expect(t.host.state('run-1').on).toBe(true)
    // Many that only hold a line open, and a laptop with the link gets in all the same.
    const many = await Promise.allSettled(
      Array.from({ length: 12 }, () => relayGuest({ url: url(t.name), room: link.room! }))
    )
    expect(many.some((m) => m.status === 'fulfilled')).toBe(true)
    many.forEach((m) => m.status === 'fulfilled' && closing.push(() => m.value.destroy()))
    const g = laptop(link)
    await letIn(t, g)
    expect(t.host.state('run-1').on).toBe(true)
  }, 40000)
  it('never reaches the page for phones', async () => {
    const t = await start()
    await expect(t.host.act({ action: 'sharePhone' }, 'run-1')).rejects.toThrow('A phone cannot')
    const link = t.link()
    const socket = tls(await relayGuest({ url: url(t.name), room: link.room! }))
    let answer = ''
    socket.on('data', (d) => (answer += d))
    socket.write(`GET /${link.share} HTTP/1.1\r\nHost: x\r\n\r\n`)
    await until(() => answer)
    expect(answer).toMatch(/^HTTP\/1\.1 404/)
  })
  it('that is slow or silent is cut, whoever was let in is not pushed out', async () => {
    const t = await start()
    const { openRelay } = await import('./remote-listen')
    const store = { ...selfSigned(), roomKey: selfSigned().key }
    const callers: { ip: string; known?: boolean }[] = []
    const door = await openRelay(
      store,
      t.name,
      (_share, _ip, upgrade, _code, caller) => {
        callers.push(caller!)
        caller!.known = true
        upgrade(() => undefined)
        return true
      },
      () => undefined
    )
    closing.push(door.close)
    const { relayRoom } = await import('./relay-line')
    const { createPrivateKey } = await import('node:crypto')
    const room = relayRoom(wire.publicText(createPrivateKey(store.roomKey)))
    const good = tls(await relayGuest({ url: url(t.name), room }))
    good.write(
      'GET /abcDEF123_-x HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
    )
    await until(() => callers.length)
    // One sends nothing; one a letter now and then, for ever.
    const silent = await relayGuest({ url: url(t.name), room })
    const drip = tls(await relayGuest({ url: url(t.name), room }))
    const drops = setInterval(() => drip.writable && drip.write('G'), 1000)
    closing.push(() => clearInterval(drops))
    silent.resume()
    await until(() => silent.destroyed && drip.destroyed, 13000)
    expect(good.destroyed).toBe(false)
  }, 30000)
})
it('the room has its own key: the relay never gets a signature of the certificate’s key', async () => {
  const states: string[] = []
  const relay = relayServer({})
  await new Promise<void>((done) => relay.server.listen(0, '127.0.0.1', done))
  closing.push(relay.close)
  const { hostStore } = await import('./remote-store')
  const kept = hostStore()
  expect(kept.roomKey).not.toBe(kept.key)
  expect(hostStore().roomKey).toBe(kept.roomKey)
  const h = relayHost({
    url: `ws://127.0.0.1:${(relay.server.address() as AddressInfo).port}`,
    roomKey: kept.roomKey,
    onGuest: () => undefined,
    onState: (s) => states.push(s)
  })
  closing.push(h.close)
  await until(() => states.includes('open'))
  const { createPrivateKey } = await import('node:crypto')
  const said = Buffer.concat(evil.seen).toString()
  expect(said).toContain(wire.publicText(createPrivateKey(kept.roomKey)))
  expect(said).not.toContain(wire.publicText(createPrivateKey(kept.key)))
})
