import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { connect, type AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import WebSocket from 'ws'
import { relayServer } from '../../cloud/apps/director-relay/src/node'
import { customer, perMinute, wayOf } from '../../cloud/apps/director-relay/src/room'
import { BLOCK, WINDOW, proofText, weigh } from '../../cloud/apps/director-relay/src/protocol'
import { relayGuest, relayHost, relayRoom, relayUrl, type RelayState } from './relay-line'
import { selfSigned, pem } from './remote-cert'
import { b64, publicText } from './remote-wire'

const until = async (check: () => unknown, ms = 5000) => {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise((r) => setTimeout(r, 10))
  }
}
const roomKey = () =>
  generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString()
const closing: (() => void)[] = []
afterEach(() => closing.splice(0).forEach((close) => close()))

async function relay(more: Parameters<typeof relayServer>[0] = {}, port = 0) {
  const made = relayServer(more)
  await new Promise<void>((done) => made.server.listen(port, '127.0.0.1', done))
  closing.push(() => made.close())
  const at = (made.server.address() as AddressInfo).port
  return { url: `ws://127.0.0.1:${at}`, port: at, close: made.close }
}
async function home(url: string, key = roomKey()) {
  const states: RelayState[] = []
  const guests: { pipe: Duplex; from: string }[] = []
  const host = relayHost({
    url,
    roomKey: key,
    onGuest(pipe, from) {
      pipe.on('error', () => undefined)
      guests.push({ pipe, from })
    },
    onState: (s) => states.push(s)
  })
  closing.push(host.close)
  const room = relayRoom(publicText(createPrivateKey(key)))
  return { host, states, guests, room, key }
}
async function ready(url: string) {
  const h = await home(url)
  await until(() => h.states.at(-1) === 'open')
  return h
}
async function pair(url: string, h: Awaited<ReturnType<typeof home>>) {
  const n = h.guests.length
  const guest = await relayGuest({ url, room: h.room })
  guest.on('error', () => undefined)
  closing.push(() => guest.destroy())
  await until(() => h.guests.length > n)
  return { guest, host: h.guests[n].pipe }
}
/** A socket that follows no rules but its own. */
function raw(url: string, headers = {}) {
  const ws = new WebSocket(url, { headers })
  const got: string[] = []
  const s = { ws, got, code: 0, status: 0, open: false }
  ws.on('open', () => (s.open = true))
  ws.on('message', (d) => got.push(d.toString()))
  ws.on('close', (c) => (s.code = c))
  ws.on('error', () => undefined)
  ws.on('unexpected-response', (_q, r) => {
    s.status = r.statusCode ?? 0
    ws.terminate()
  })
  closing.push(() => ws.terminate())
  return s
}
const collect = (pipe: Duplex) => {
  const parts: Buffer[] = []
  pipe.on('data', (d) => parts.push(d))
  return () => Buffer.concat(parts)
}

describe('the way through a relay', () => {
  it('passes bytes on unchanged, both ways and in order, also many more than one side may hold', async () => {
    const { url } = await relay()
    const h = await ready(url)
    const { guest, host } = await pair(url, h)
    expect(h.guests[0].from).toBe('127.0.0.1')
    const up = randomBytes(5 * WINDOW + 17),
      down = randomBytes(3 * WINDOW + 5)
    const atHome = collect(host),
      atGuest = collect(guest)
    guest.write(up)
    for (let i = 0; i < down.length; i += 70001) {
      host.write(down.subarray(i, i + 70001))
    }
    await until(() => atHome().length === up.length && atGuest().length === down.length)
    expect(atHome().equals(up) && atGuest().equals(down)).toBe(true)
  })
  it('gives everything written before the end, then the end, on both sides', async () => {
    const { url } = await relay()
    const { guest, host } = await pair(url, await ready(url))
    const all = collect(guest)
    let ended = false
    guest.on('end', () => (ended = true))
    const last = randomBytes(2 * WINDOW)
    host.resume().end(last)
    await until(() => ended)
    expect(all().equals(last)).toBe(true)
    await until(() => guest.destroyed && host.destroyed)
  })
  it('holds the sender up while the other side does not read, and goes on after', async () => {
    const { url } = await relay()
    const { guest, host } = await pair(url, await ready(url))
    const sent = randomBytes(4 * WINDOW)
    let out = false
    host.write(sent, () => (out = true))
    await new Promise((r) => setTimeout(r, 300))
    expect(out).toBe(false)
    expect(guest.readableLength).toBeLessThanOrEqual(WINDOW)
    const all = collect(guest)
    await until(() => out && all().length === sent.length)
    expect(all().equals(sent)).toBe(true)
  })
  it('keeps the lines of several guests apart: one that hangs does not hold up another', async () => {
    const { url } = await relay()
    const h = await ready(url)
    const slow = await pair(url, h)
    slow.host.write(randomBytes(3 * WINDOW))
    const quick = await pair(url, h)
    const all = collect(quick.guest)
    quick.host.write('hello')
    await until(() => all().toString() === 'hello')
    slow.guest.destroy()
    await until(() => slow.host.destroyed)
    quick.host.write(' again')
    await until(() => all().toString() === 'hello again')
  })
  it('comes back by itself when the relay was away, and says so', async () => {
    const first = await relay()
    const h = await ready(first.url)
    first.close()
    await until(() => h.states.at(-1) === 'lost')
    await expect(relayGuest({ url: first.url, room: h.room })).rejects.toThrow(
      'The relay could not be reached.'
    )
    await relay({}, first.port)
    await until(() => h.states.at(-1) === 'open')
    await pair(first.url, h)
  })
  it('says plainly that nobody is there, and stops dialling when told to', async () => {
    const { url } = await relay()
    const room = b64(randomBytes(32))
    await expect(relayGuest({ url, room })).rejects.toThrow(
      'The other computer is not connected to the relay right now.'
    )
    const stop = new AbortController()
    stop.abort()
    await expect(relayGuest({ url, room, signal: stop.signal })).rejects.toThrow()
  })
  it('talks to a relay elsewhere only over TLS, and only with a certificate that is checked', async () => {
    expect(relayUrl('relay.example.org')).toBe('wss://relay.example.org')
    expect(relayUrl('127.0.0.1.example.org')).toBe('wss://127.0.0.1.example.org')
    expect(relayUrl('127.0.0.1:99')).toBe('ws://127.0.0.1:99')
    const made = selfSigned()
    const { url } = await relay({ tls: { key: made.key, cert: pem(made.certificate) } })
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
    try {
      const h = await home(url.replace('ws:', 'wss:'))
      await until(() => h.states.includes('lost'))
      expect(h.states).not.toContain('open')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
describe('a stranger at the relay', () => {
  it('cannot sit in the place of a home computer', async () => {
    const { url } = await relay()
    const h = await ready(url)
    const mine = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
    const theirs = createPrivateKey(h.key)
    const nonceOf = async (s: ReturnType<typeof raw>) => {
      await until(() => s.got.length)
      return JSON.parse(s.got[0]).nonce as string
    }
    const signed = (key: typeof mine, relayName: string, nonce: string) =>
      b64(sign('sha384', proofText(relayName, h.room, nonce), { key, dsaEncoding: 'ieee-p1363' }))
    const name = new URL(url).host
    let old = ''
    for (const answer of [
      // Its own key, the right key with a wrong signature, a proof made for another relay, one from before.
      (n: string) => ({ t: 'home', key: publicText(mine), proof: signed(mine, name, n) }),
      (n: string) => ({ t: 'home', key: publicText(theirs), proof: signed(mine, name, n) }),
      (n: string) => ({
        t: 'home',
        key: publicText(theirs),
        proof: signed(theirs, 'other.example.org', (old = n))
      }),
      () => ({ t: 'home', key: publicText(theirs), proof: signed(theirs, name, old) }),
      () => ({ t: 'home' }),
      () => null
    ]) {
      const s = raw(`${url}/${h.room}/home`)
      const nonce = await nonceOf(s)
      s.ws.send(JSON.stringify(answer(nonce)))
      await until(() => s.code)
      expect(s.code).toBe(4401)
      expect(s.got).toHaveLength(1)
    }
    // All that time the real one was there.
    expect(h.states.at(-1)).toBe('open')
    await pair(url, h)
  })
  it('cannot take a guest that is not its own, nor one twice', async () => {
    const { url } = await relay()
    const h = await ready(url)
    const s = raw(`${url}/${h.room}/take/${b64(randomBytes(24))}`)
    await until(() => s.status)
    expect(s.status).toBe(404)
    await pair(url, h)
    expect(h.guests).toHaveLength(1)
  })
  it('gets only its own line cut when it breaks the rules', async () => {
    const { url } = await relay()
    const h = await ready(url)
    const good = await pair(url, h)
    const all = collect(good.guest)
    for (const bad of [
      (ws: WebSocket) => ws.send(randomBytes(BLOCK + 1)),
      (ws: WebSocket) => ws.send(Buffer.alloc(0)),
      (ws: WebSocket) => ws.send('{"t":"took","n":300000}'),
      (ws: WebSocket) => ws.send('{"t":"took","n":-5}'),
      (ws: WebSocket) => ws.send('{"t":"go"}'),
      (ws: WebSocket) => ws.send('null'),
      (ws: WebSocket) => ws.send('x'.repeat(5000)),
      // More than the other side said it took: thousands of tiny ones as well as big ones.
      (ws: WebSocket) => {
        for (let i = 0; i <= WINDOW / weigh(1); i++) {
          ws.send(Buffer.alloc(1))
        }
      }
    ]) {
      const n = h.guests.length
      const s = raw(`${url}/${h.room}/guest`)
      await until(() => s.got.length && h.guests.length > n)
      bad(s.ws)
      await until(() => s.code)
      expect([4400, 1009]).toContain(s.code)
      await until(() => h.guests[n].pipe.readableEnded || !h.guests[n].pipe.writable)
    }
    good.host.write('still here')
    await until(() => all().toString() === 'still here')
    expect(h.states.at(-1)).toBe('open')
  })
  it('with one address gets a few places, and cannot push out who came before', async () => {
    const { url } = await relay()
    const h = await ready(url)
    const good = await pair(url, h)
    const many = Array.from({ length: 12 }, () => raw(`${url}/${h.room}/guest`))
    await until(() => many.every((s) => s.open || s.status))
    expect(many.filter((s) => s.status === 429)).toHaveLength(5)
    const all = collect(good.guest)
    good.host.write('x')
    await until(() => all().length)
  })
  it('from many addresses makes place only among those that just came', async () => {
    let at = Date.now()
    const { url } = await relay({ behind: true, now: () => at })
    const h = await ready(url)
    const good = await pair(url, h)
    at += 25000
    const crowd = Array.from({ length: 40 }, (_, i) =>
      raw(`${url}/${h.room}/guest`, { 'x-forwarded-for': `6.6.6.6, 10.0.0.${i % 10}` })
    )
    await until(() => crowd.every((s) => s.open || s.status))
    // Somebody new, from an address of their own, still comes in and stays.
    const late = raw(`${url}/${h.room}/guest`, { 'x-forwarded-for': '10.9.9.9' })
    await until(() => late.got.length)
    const all = collect(good.guest)
    good.host.write('x')
    await until(() => all().length)
    expect(late.code).toBe(0)
    expect(crowd.some((s) => s.code === 4429)).toBe(true)
  })
  it('cannot use up the calls of the whole room with one address', async () => {
    const { url } = await relay({ behind: true })
    const h = await ready(url)
    const call = async (from: string) => {
      const s = raw(`${url}/${h.room}/guest`, { 'x-forwarded-for': from })
      await until(() => s.got.length || s.status)
      s.ws.terminate()
      await until(() => s.code)
      return s.status
    }
    const statuses: number[] = []
    for (let i = 0; i < 30; i++) {
      statuses.push(await call('10.0.0.1'))
    }
    expect(statuses.filter((n) => n === 0).length).toBeLessThanOrEqual(20)
    expect(statuses.at(-1)).toBe(429)
    expect(await call('10.0.0.2')).toBe(0)
  })
  it('that never closes its side after a refusal is cut', async () => {
    const { port } = await relay()
    const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true })
    closing.push(() => socket.destroy())
    let closed = false
    socket.on('error', () => undefined).on('close', () => (closed = true))
    socket.write('GET /x HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    let answer = ''
    socket.on('data', (d) => (answer += d))
    await until(() => answer)
    expect(answer).toContain('404')
    // The caller holds on; what it writes now meets a closed door.
    const timer = setInterval(() => socket.write('x'), 50)
    closing.push(() => clearInterval(timer))
    await until(() => closed)
  })
  it('is counted by address, and a page in a browser is not let in at all', async () => {
    const { url } = await relay()
    const s = raw(`${url}/${b64(randomBytes(32))}/home`, { origin: 'https://example.org' })
    await until(() => s.status)
    expect(s.status).toBe(404)
    const statuses: number[] = []
    for (let i = 0; i < 65; i++) {
      const one = raw(`${url}/${b64(randomBytes(32))}/guest`)
      await until(() => one.status)
      statuses.push(one.status)
    }
    expect(statuses.filter((n) => n === 404)).toHaveLength(60)
    expect(statuses.at(-1)).toBe(429)
  })
  it('that says nothing is sent away; an idle line too, a used one not', async () => {
    let at = Date.now()
    const { url } = await relay({ now: () => at })
    const h = await ready(url)
    const silent = raw(`${url}/${h.room}/home`)
    await until(() => silent.got.length)
    const used = await pair(url, h)
    at += 16000
    const next = await pair(url, h)
    await until(() => silent.code)
    at += 9 * 60000
    used.guest.write('x')
    await until(() => used.host.readableLength)
    at += 2 * 60000
    await pair(url, h)
    await until(() => next.guest.destroyed || !next.guest.writable)
    expect(used.guest.writable).toBe(true)
  })
  it('the same computer connected twice: the older one stops and does not fight for the place', async () => {
    const { url } = await relay()
    const h = await ready(url)
    const line = await pair(url, h)
    const second = await home(url, h.key)
    await until(() => second.states.at(-1) === 'open' && h.states.at(-1) === 'refused')
    const all = collect(line.guest)
    line.host.write('goes on')
    await until(() => all().toString() === 'goes on')
  })
})
describe('the small rules', () => {
  it('knows its three ways and nothing else', () => {
    const room = 'r'.repeat(43)
    expect(wayOf(`/${room}/guest`)).toEqual({ room, role: 'guest', ticket: '' })
    expect(wayOf(`/${room}/take/${'t'.repeat(32)}`)?.role).toBe('data')
    for (const bad of [
      '/',
      `/${room}`,
      `/${room}/take`,
      `/${room}/data`,
      `/${room}/home/`,
      `/${room}x/home`
    ]) {
      expect(wayOf(bad)).toBeUndefined()
    }
  })
  it('counts a whole block of new addresses as one caller', () => {
    expect(customer('2001:db8:1:2:3:4:5:6')).toBe(customer('2001:db8:1:2::9'))
    expect(customer('2001:db8::1')).toBe('2001:db8:0:0')
    expect(customer('::ffff:10.0.0.1')).toBe('10.0.0.1')
  })
  it('counts by the minute and never keeps more than it may', () => {
    let at = 0
    const calls = perMinute(2, () => at, 3)
    expect([calls('a'), calls('a'), calls('a')]).toEqual([true, true, false])
    at = 60001
    expect(calls('a')).toBe(true)
    calls('a')
    'bcd'.split('').forEach(calls)
    expect(calls('a')).toBe(true)
  })
})
