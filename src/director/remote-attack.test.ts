import { describe, expect, it, vi, afterEach } from 'vitest'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as tlsConnect, type TLSSocket } from 'node:tls'
import { connect as tcpConnect } from 'node:net'
import { request } from 'node:https'
import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import WebSocket from 'ws'

// The host as someone on the same network meets it, with a client that does not follow the rules.
const dir = vi.hoisted(() => ({ root: '' }))
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  },
  windows: false,
  providerPath: (_folder: string, path: string) => path
}))
vi.mock('electron', () => ({ shell: {}, clipboard: {}, Menu: {} }))
dir.root = mkdtempSync(join(tmpdir(), 'remote-attack-'))

import { remoteHost } from './remote-host'
import { remoteTerminal } from './program-io'
import type { Entry } from './workspace'
import * as wire from './remote-wire'
import type { Command } from './shared'

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (check: () => unknown, ms = 4000) => {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await pause(15)
  }
}
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
let host: ReturnType<typeof remoteHost>
const audit: string[] = []
const ran: Command[] = []
let hang = false
async function share(more: Partial<Command> = {}) {
  audit.length = ran.length = 0
  hang = false
  host = remoteHost({
    changed: () => undefined,
    audit: (line) => audit.push(line),
    left: () => undefined,
    run: (_run, c) => {
      ran.push(c)
      return hang ? new Promise(() => undefined) : Promise.resolve(undefined)
    }
  })
  await host.act(
    { action: 'shareStart', text: '127.0.0.1', force: true, write: true, ...more },
    'run-1'
  )
  return wire.parseLink(host.state('run-1').link!)
}
afterEach(() => host?.stop())
type Raw = {
  ws: WebSocket
  frames: Record<string, unknown>[]
  closed: () => number | undefined
  sent: string[]
}
/** A socket that pins nothing and sends what the test tells it to. */
function raw(link: wire.Peer, path = link.share): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({ host: link.host, port: link.port, rejectUnauthorized: false })
    socket.once('error', reject)
    socket.once('secureConnect', () => {
      const ws = new WebSocket(`ws://${link.host}:${link.port}/${path}`, {
        createConnection: () => socket
      })
      const frames: Record<string, unknown>[] = []
      let code: number | undefined
      const sent: string[] = []
      const send = ws.send.bind(ws)
      ws.send = ((data: string) => {
        sent.push(data)
        send(data)
      }) as typeof ws.send
      ws.on('message', (d) => frames.push(JSON.parse(d.toString())))
      ws.on('close', (c) => (code = c))
      ws.on('error', () => (code ??= -1))
      ws.on('unexpected-response', () => (code = -2))
      ws.on('open', () => resolve({ ws, frames, closed: () => code, sent }))
      setTimeout(() => resolve({ ws, frames, closed: () => code ?? -3, sent }), 1500)
    })
  })
}
function hello(link: wire.Link, key: KeyObject, nonce: string, more: object = {}) {
  return JSON.stringify({
    t: 'hello',
    v: wire.VERSION,
    device: { name: 'Mallory', key: wire.publicText(key) },
    proof: wire.prove(key, nonce, link.share, link.fingerprint),
    fingerprint: link.fingerprint,
    secret: link.secret,
    ...more
  })
}
async function enter(link: wire.Link, key = newKey()) {
  const c = await raw(link)
  await until(() => c.frames.length)
  c.ws.send(hello(link, key, c.frames[0].nonce as string))
  await until(() => c.frames.some((f) => f.t === 'welcome'))
  return c
}
const command = async (c: Raw, n: number, body: unknown) => {
  c.ws.send(JSON.stringify({ t: 'cmd', n, c: body }))
  await until(() => c.frames.some((f) => f.t === 'reply' && f.n === n))
  return c.frames.find((f) => f.t === 'reply' && f.n === n)!
}

describe('someone on the same network', () => {
  it('cannot talk an older TLS, plain HTTP or an unknown address into an answer', async () => {
    const link = await share()
    const old = await new Promise<string>((done) => {
      const s = tlsConnect({ host: '127.0.0.1', port: link.port, maxVersion: 'TLSv1.2' })
      s.once('secureConnect', () => done('connected'))
      s.once('error', (e) => done(String(e.message)))
    })
    expect(old).toMatch(/alert|version|handshake|ECONNRESET/i)
    const status = await new Promise<number>((done) =>
      request(
        { host: '127.0.0.1', port: link.port, path: `/${link.share}`, rejectUnauthorized: false },
        (res) => done(res.statusCode ?? 0)
      ).end()
    )
    expect(status).toBe(404)
    for (const path of ['', 'aaaaaaaaaaaa', `${link.share}/../x`, `${link.share}x`, '%2e%2e']) {
      const c = await raw(link, path)
      await until(() => c.closed() !== undefined)
      expect(c.frames).toEqual([])
    }
    // A path that only resolves to the share is not the share: the request line is taken as written.
    for (const path of [
      `/../${link.share}`,
      `/x/../${link.share}`,
      `//${link.share}`,
      `/${link.share}/`
    ]) {
      const answer = await new Promise<string>((done) => {
        const s = tlsConnect({ host: '127.0.0.1', port: link.port, rejectUnauthorized: false })
        let got = ''
        s.on('data', (d) => (got += d)).on('error', () => undefined)
        s.on('close', () => done(got))
        s.once('secureConnect', () =>
          s.write(
            `GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
              'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n'
          )
        )
      })
      expect(answer).toBe('')
    }
    expect(host.state('run-1').on).toBe(true)
    expect(audit.join('\n')).not.toContain('wrong')
  })
  it('cannot replay a recorded entry: the proof is bound to one connection', async () => {
    const link = await share()
    const key = newKey()
    const first = await enter(link, key)
    const recorded = first.sent[0]
    // An always allowed device: its entry would need no secret, only the proof.
    const again = await raw(link)
    await until(() => again.frames.length)
    again.ws.send(recorded)
    await until(() => again.closed() !== undefined)
    expect(again.frames.at(-1)).toMatchObject({ t: 'refused', reason: 'This link is not valid.' })
    expect(audit.some((l) => l.includes('wrong device proof'))).toBe(true)
    expect(again.frames[0].nonce).not.toBe(first.frames[0].nonce)
  })
  it('is refused with an older protocol, a wrong key, a second hello or a command before hello', async () => {
    const link = await share()
    const versions = await raw(link)
    await until(() => versions.frames.length)
    versions.ws.send(hello(link, newKey(), versions.frames[0].nonce as string, { v: 0 }))
    await until(() => versions.closed() !== undefined)
    expect(versions.frames.at(-1)).toMatchObject({ t: 'refused' })
    expect(String(versions.frames.at(-1)!.reason)).toContain('same version')
    for (const pair of [
      generateKeyPairSync('ec', { namedCurve: 'prime256v1' }),
      generateKeyPairSync('rsa', { modulusLength: 2048 })
    ]) {
      const c = await raw(link)
      await until(() => c.frames.length)
      const text = wire.b64(pair.publicKey.export({ format: 'der', type: 'spki' }))
      c.ws.send(
        JSON.stringify({
          t: 'hello',
          v: wire.VERSION,
          device: { name: 'x', key: text },
          proof: 'A'.repeat(140),
          fingerprint: link.fingerprint,
          secret: link.secret
        })
      )
      await until(() => c.closed() !== undefined)
      expect(c.frames.some((f) => f.t === 'welcome')).toBe(false)
    }
    expect(host.state('run-1').used).toBe(false)
    const early = await raw(link)
    await until(() => early.frames.length)
    early.ws.send(JSON.stringify({ t: 'cmd', n: 1, c: { action: 'send', id: 'x', text: 'x' } }))
    await until(() => early.closed() !== undefined)
    const twice = await enter(link)
    twice.ws.send(twice.sent[0])
    await until(() => twice.closed() !== undefined)
    for (const junk of ['not json', '[]', 'null', '{"t":"unknown"}']) {
      const c = await raw(link)
      await until(() => c.frames.length)
      c.ws.send(junk)
      await until(() => c.closed() !== undefined)
    }
    expect(ran).toEqual([])
  })
  it('cannot send oversized or binary frames, or parts without full control', async () => {
    const link = await share({ name: 'view' })
    const big = await raw(link)
    await until(() => big.frames.length)
    big.ws.send(JSON.stringify({ t: 'hello', pad: 'x'.repeat(wire.FRAME) }))
    await until(() => big.closed() !== undefined)
    expect(big.closed()).toBe(1009)
    const viewer = await enter(link)
    viewer.ws.send(Buffer.from([1, 2, 3]))
    await until(() => viewer.closed() !== undefined)
    await host.act({ action: 'shareLink', force: true, write: true }, 'run-1')
    const fresh = wire.parseLink(host.state('run-1').link!)
    const parts = await enter(fresh)
    parts.ws.send(JSON.stringify({ t: 'part', i: 0, last: false, d: 'AAAA' }))
    await until(() => parts.closed() !== undefined)
    expect(ran).toEqual([])
  })
  it('gets no answer for a command outside the list, and a flood is held back', async () => {
    const link = await share()
    const c = await enter(link)
    let n = 0
    for (const action of ['constructor', '__proto__', 'toString', 'shareStop', 'settings', '']) {
      const reply = await command(c, ++n, { action })
      expect(reply.ok).toBe(false)
    }
    expect((await command(c, ++n, 'send')).ok).toBe(false)
    // A command name cannot write a line of its own into the record.
    await command(c, ++n, { action: 'x\nremote: Forged (line)' })
    expect(audit.at(-1)).toMatch(/refused "x\?remote\?\?Forged\?\?line\?"$/)
    expect(audit.some((l) => /[\r\n]/.test(l))).toBe(false)
    expect((await command(c, ++n, { action: 'send', id: { $bytes: 'AA==' }, text: 7 })).ok).toBe(
      true
    )
    expect(ran.at(-1)).toMatchObject({ action: 'send', id: undefined, text: undefined })
    hang = true
    for (let i = 0; i < 80; i++) {
      c.ws.send(JSON.stringify({ t: 'cmd', n: 1000 + i, c: { action: 'sample' } }))
    }
    await until(() => c.frames.some((f) => f.error === 'Too many commands at once.'))
    expect(c.frames.filter((f) => f.error === 'Too many commands at once.').length).toBe(16)
  })
  it('cannot hold the door open by saying nothing', async () => {
    const link = await share()
    const idle: TLSSocket[] = []
    const silent = await raw(link)
    for (let i = 0; i < 15; i++) {
      await raw(link)
    }
    const extra = await raw(link)
    await until(() => extra.closed() !== undefined)
    expect(extra.frames).toEqual([])
    // A connection that never finishes the TLS handshake, and one that never sends a request.
    const mute = tcpConnect(link.port, '127.0.0.1')
    let muteClosed = false
    mute.on('close', () => (muteClosed = true)).on('error', () => undefined)
    const half = tlsConnect({ host: '127.0.0.1', port: link.port, rejectUnauthorized: false })
    idle.push(half)
    let halfClosed = false
    half.on('close', () => (halfClosed = true)).on('error', () => undefined)
    await until(() => silent.closed() !== undefined && muteClosed && halfClosed, 9000)
    const after = await enter(link)
    expect(after.frames.some((f) => f.t === 'welcome')).toBe(true)
  }, 15000)
})
describe('a file sent by a guest', () => {
  it('lands under a name of the host’s own in the app’s attachment folder, whatever the guest calls it', async () => {
    const entry = {
      view: { folder: '/work', board: { nodes: [{ id: 'n1', screen: 's1', folder: '' }] } }
    } as unknown as Entry
    const bytes = new Uint8Array([104, 105])
    const placed = (await remoteTerminal(
      { action: 'attachment', id: 's1', text: '', bytes, name: '../../../../tmp/evil.sh' },
      entry,
      'remote:1',
      () => undefined
    )) as string
    const folder = join(dir.root, 'attachments')
    const files = readdirSync(folder)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^[0-9a-f-]{36}\.sh$/)
    expect(placed).toContain(join(folder, files[0]))
    expect(readFileSync(join(folder, files[0]), 'utf8')).toBe('hi')
    const odd = (await remoteTerminal(
      { action: 'attachment', id: 's1', text: '', bytes, name: 'x.sh/../../y' },
      entry,
      'remote:1',
      () => undefined
    )) as string
    expect(odd.startsWith(`'${folder}/`) || odd.startsWith(`${folder}/`)).toBe(true)
    // A screen of another Director does not exist for this guest.
    const none = remoteTerminal(
      { action: 'input', id: 'other', text: 'rm -rf ~\r' },
      entry,
      'r',
      () => 0
    )
    expect(none).toBeUndefined()
    expect(readdirSync(folder)).toHaveLength(2)
  })
})
