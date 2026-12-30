// A home computer with trusted devices, as somebody meets it who does not follow the rules.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { connect, type TLSSocket } from 'node:tls'
import { generateKeyPairSync, type KeyObject } from 'node:crypto'
import WebSocket from 'ws'

const dir = vi.hoisted(() => ({ root: '' }))
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  }
}))
import { remoteHost } from './remote-host'
import { hostStore } from './remote-store'
import { threeMonths, trustStore } from './remote-trust'
import { cleanCommand, cleanView, refusal } from './remote-rules'
import { easy } from './remote-easy'
import { moment, past } from './remote-admit'
import { initial, relayName, validSettings } from './preferences'
import { fileWork } from './file-writer'
import * as wire from './remote-wire'
import type { Command, View } from './shared'

const PASSWORD = 'correct horse battery'
const until = async (check: () => unknown, ms = 6000) => {
  for (const end = performance.now() + ms; !check();) {
    if (performance.now() > end) {
      throw new Error('timed out')
    }
    await new Promise((r) => setTimeout(r, 10))
  }
}
const newKey = () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
const file = () => join(dir.root, 'remote-trust.json')
const written = () => fileWork(file(), async () => {})
const saved = () => JSON.parse(readFileSync(file(), 'utf8'))
const edit = (change: (v: any) => void) => {
  const v = saved()
  change(v)
  writeFileSync(file(), JSON.stringify(v))
}
let host: ReturnType<typeof remoteHost>
let audit: string[] = []
let ran: Command[] = []
/** What a terminal of this computer says when it is opened. */
let screen = ''
function open() {
  // A list of its own: what an earlier computer still says while it closes does not count here.
  const lines: string[] = (audit = [])
  host = remoteHost({
    changed: () => undefined,
    audit: (line) => lines.push(line),
    left: () => undefined,
    run: async (_run, c, _who, out) => {
      ran.push(c)
      if (c.action === 'attach') {
        out(c.id!, screen)
      }
    }
  })
}
const act = (action: string, more: object = {}, run = 'run-1') => host.act({ action, ...more }, run)
const state = () => host.state('run-1')
const link = () => wire.parseLink(state().link!)
beforeEach(() => {
  dir.root = mkdtempSync(join(tmpdir(), 'remote-trust-'))
  ran = []
  open()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  host.stop()
  await written()
})
type Said = Record<string, any>
/** A line that sends exactly what the test says. */
async function line(peer: wire.Peer) {
  const socket: TLSSocket = connect({
    host: peer.host,
    port: peer.port,
    rejectUnauthorized: false
  })
  const got: Said[] = []
  let closed = false
  await new Promise<void>((done) => socket.once('secureConnect', done))
  const key = wire.lineKey(socket)
  const s = wire.freshPart()
  const ws = new WebSocket(`ws://${peer.host}:${peer.port}/${peer.share}`, {
    createConnection: () => socket
  })
  ws.on('message', (d) => got.push(JSON.parse(d.toString())))
  ws.on('close', () => (closed = true))
  ws.on('error', () => (closed = true))
  await until(() => got.length || closed)
  let read = 1
  return {
    /** What a laptop would show: possible only once home showed its part. */
    get code() {
      const r = got.find((m) => m.t === 'wait')?.r
      return r ? wire.codeOf(key, r, s) : 'AAA-AAA'
    },
    codeWith: (r: string) => wire.codeOf(key, r, s),
    got,
    ws,
    closed: () => closed,
    say: (m: object) => ws.send(JSON.stringify(m)),
    /** The next message, or 'closed'. */
    async next(): Promise<Said> {
      await until(() => got.length > read || closed)
      return got[read] ? got[read++] : { t: 'closed' }
    },
    hello(key: KeyObject, more: object = {}, name = 'Laptop') {
      this.say({
        t: 'hello',
        v: wire.VERSION,
        device: { name, key: wire.publicText(key) },
        proof: wire.prove(key, got[0].nonce, peer.share, peer.fingerprint),
        fingerprint: peer.fingerprint,
        s,
        ...more
      })
    },
    async command(c: object) {
      const n = got.length + 1000
      this.say({ t: 'cmd', n, c })
      await until(() => got.some((m) => m.t === 'reply' && m.n === n))
      return got.find((m) => m.n === n)!
    }
  }
}
/** Shares, and lets one device in that is trusted from then on. */
async function trusted(more: { write?: boolean; name?: string } = {}) {
  const { write = true, name = 'Laptop' } = more
  if (!state().on) {
    await act('shareStart', { text: '127.0.0.1' })
  } else {
    await act('shareLink')
  }
  if (!state().trust.password) {
    await act('sharePassword', { text: PASSWORD })
  }
  const key = newKey()
  const { secret, ...peer } = link()
  const l = await line(peer)
  l.hello(key, { secret }, name)
  expect(await l.next()).toEqual({ t: 'wait', r: expect.any(String) })
  const id = state().asking!.device
  await act('shareCode', { id, text: l.code })
  await act('shareAnswer', { id, text: 'trust', write })
  expect(await l.next()).toEqual({ t: 'password' })
  l.say({ t: 'password', text: PASSWORD })
  const welcome = await l.next()
  expect(welcome.t).toBe('welcome')
  return { key, peer, id, l, welcome }
}
async function comes(peer: wire.Peer, key: KeyObject, more: object = {}) {
  const l = await line(peer)
  l.hello(key, more)
  return { l, first: await l.next() }
}

describe('a new device', () => {
  it('is let in only after the code of its own connection was typed, three tries at most', async () => {
    await act('shareStart', { text: '127.0.0.1' })
    const { secret, ...peer } = link()
    const thief = await line(peer)
    const own = await line(peer)
    thief.hello(newKey(), { secret }, 'Laptop')
    const { t, r } = await thief.next()
    expect(t).toBe('wait')
    expect(own.codeWith(r)).not.toBe(thief.code)
    const id = state().asking!.device
    for (const text of ['once', 'trust']) {
      await expect(act('shareAnswer', { id, text })).rejects.toThrow('Type the code')
    }
    for (let i = 0; i < 3; i++) {
      expect(state().asking?.right).toBeFalsy()
      await act('shareCode', { id, text: own.code })
    }
    expect(await thief.next()).toMatchObject({ t: 'refused' })
    expect(state().asking).toBeUndefined()
    expect(state().link).toBeUndefined()
  })
  it('hears home’s part of the code only with its proof and an unused link', async () => {
    const { key, peer } = await trusted()
    await act('shareLink')
    const { secret } = link()
    const heard: Said[] = []
    const says = async (from: KeyObject, more: object) => {
      const { l, first } = await comes(peer, from, more)
      heard.push(...l.got)
      l.ws.terminate()
      return first
    }
    expect((await says(newKey(), {})).t).toBe('refused')
    expect((await says(newKey(), { secret: 'x'.repeat(22) })).t).toBe('refused')
    expect((await says(newKey(), { secret, proof: 'x'.repeat(100) })).t).toBe('refused')
    // Trusted: it needs no code, and the link it brought is spent.
    expect((await says(key, { secret })).t).toBe('password')
    expect((await says(newKey(), { secret })).t).toBe('refused')
    expect(heard.some((m) => 'r' in m)).toBe(false)
    const commits = heard.filter((m) => m.t === 'nonce').map((m) => m.commit)
    expect(new Set(commits).size).toBe(5)

    await act('shareLink')
    const { l, first } = await comes(peer, newKey(), { secret: link().secret })
    expect(wire.commitOf(first.r)).toBe(l.got[0].commit)
  })
  it('gets no code with a part of another length, or none', async () => {
    await act('shareStart', { text: '127.0.0.1' })
    for (const s of [undefined, '', 'x', 7, `${wire.freshPart()}A`, 'é'.repeat(43)]) {
      await act('shareLink')
      const { secret, ...peer } = link()
      const { l, first } = await comes(peer, newKey(), { secret, s })
      expect(first).toMatchObject({
        t: 'refused',
        reason: expect.stringContaining('no check code')
      })
      expect(l.got.some((m) => 'r' in m)).toBe(false)
      expect(state().asking).toBeUndefined()
    }
  })
  it('is not trusted without a password here, or without a safe place for its key', async () => {
    await act('shareStart', { text: '127.0.0.1' })
    const { secret, ...peer } = link()
    const l = await line(peer)
    l.hello(newKey(), { secret, keeps: false })
    await l.next()
    const id = state().asking!.device
    await act('shareCode', { id, text: l.code })
    expect(state().asking).toMatchObject({ right: true, keyless: true })
    await expect(act('shareAnswer', { id, text: 'trust' })).rejects.toThrow('cannot be trusted')
    await act('shareAnswer', { id, text: 'once' })
    expect(await l.next()).toMatchObject({ t: 'welcome', rights: 'view' })

    await act('shareLink')
    const next = link()
    const other = await line(peer)
    other.hello(newKey(), { secret: next.secret })
    await other.next()
    const second = state().asking!.device
    await act('shareCode', { id: second, text: other.code })
    await expect(act('shareAnswer', { id: second, text: 'trust' })).rejects.toThrow(
      'Set a password'
    )
    expect(state().trust.devices).toEqual([])
  })
  it('that was always allowed by an older version is asked about anew, and that is said once', async () => {
    host.stop()
    hostStore()
    const path = join(dir.root, 'remote-host.json')
    const key = newKey()
    const id = wire.deviceKey(wire.publicText(key))!.id
    const old = { name: 'Desk', key: wire.publicText(key), added: 1, run: 'run-1', rights: 'full' }
    const kept = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...kept, devices: { [id]: old } }))
    open()
    await act('shareStart', { text: '127.0.0.1' })
    expect(state().notice).toContain('asked about once more')
    const { secret, ...peer } = link()
    expect((await comes(peer, key)).first.t).toBe('refused')
    expect((await comes(peer, key, { secret })).first.t).toBe('wait')
    expect(readFileSync(path, 'utf8')).not.toContain('devices')
    await act('shareStop')
    await act('shareStart', { text: '127.0.0.1' })
    expect(state().notice).toBeUndefined()
  })
})
describe('the password', () => {
  it('is never asked of, or taken from, a device that is not trusted', async () => {
    const { peer } = await trusted()
    const stranger = await comes(peer, newKey())
    expect(stranger.first.t).toBe('refused')
    await act('shareLink')
    const waiting = await comes(peer, newKey(), { secret: link().secret })
    expect(waiting.first.t).toBe('wait')
    waiting.l.say({ t: 'password', text: PASSWORD })
    expect((await waiting.l.next()).t).toBe('closed')
    // Before saying who it is, and in place of the proof.
    const early = await line(peer)
    early.say({ t: 'password', text: PASSWORD })
    expect((await early.next()).t).toBe('closed')
    expect(state().trust.devices).toHaveLength(1)
  })
  it('stands in the way of a copied device key, and of a trusted device with a link', async () => {
    const { peer, key } = await trusted()
    await act('shareLink')
    for (const more of [{}, { secret: link().secret }, { ticket: 'x'.repeat(32) }]) {
      const { l, first } = await comes(peer, key, more)
      expect(first).toEqual({ t: 'password' })
      l.say({ t: 'cmd', n: 1, c: { action: 'sample' } })
      expect((await l.next()).t).toBe('closed')
    }
    expect(ran).toEqual([])
  })
  it('gives six tries over all connections, then a wait that a restart does not end', async () => {
    const { peer, key, id, l } = await trusted()
    // All at once, each on a line of its own: they are counted one after the other.
    const lines = await Promise.all(Array.from({ length: 8 }, () => comes(peer, key)))
    lines.forEach(({ l }) => l.say({ t: 'password', text: 'wrong wrong wrong' }))
    const answers = await Promise.all(lines.map(({ l }) => l.next()))
    expect(answers.filter((m) => m.wrong)).toHaveLength(6)
    // The sixth hears of the wait, and the two that were not looked at.
    // (This computer's clock may step back a few seconds meanwhile.)
    expect(answers.filter((m) => m.wait > 50 && m.wait <= 63).length).toBeGreaterThanOrEqual(3)
    expect(answers.filter((m) => !m.wrong)).toHaveLength(2)
    expect(saved().devices[id].wrong).toBe(6)
    // The right one is not looked at now; the line that is open is not touched.
    const { l: right, first } = await comes(peer, key)
    expect(first.wait).toBeGreaterThan(50)
    right.say({ t: 'password', text: PASSWORD })
    expect(await right.next()).toMatchObject({ t: 'password', wait: expect.any(Number) })
    expect(l.closed()).toBe(false)
    await act('shareStop')
    host.stop()
    await written()
    open()
    await act('shareStart', { text: '127.0.0.1' })
    const { secret: _s, ...again } = link()
    expect((await comes(again, key)).first.wait).toBeGreaterThan(40)
    expect(state().trust.visits.at(-1)).toMatchObject({ name: 'Laptop', wrong: 6 })
    // A minute later the right one does, and six more wrong ones wait five minutes.
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + 61000)
    const later = await comes(again, key)
    expect(later.first).toEqual({ t: 'password' })
    for (let i = 0; i < 6; i++) {
      later.l.say({ t: 'password', text: 'wrong wrong wrong' })
      expect(await later.l.next()).toMatchObject({ wrong: true, ...(i === 5 && { wait: 300 }) })
    }
  }, 30000)
  it('counts a try before it looks at it', async () => {
    const { peer, key, id } = await trusted()
    const { l } = await comes(peer, key)
    l.say({ t: 'password', text: 'wrong wrong wrong' })
    await until(() => saved().devices[id].wrong === 1)
    l.ws.terminate()
    expect(l.got.some((m) => m.wrong)).toBe(false)
  })
  it('wrong a hundred times in a row ends the trust', async () => {
    const { id } = await trusted()
    await act('shareStop')
    host.stop()
    await written()
    edit((v) => (v.devices[id].wrong = 99))
    const trust = trustStore()
    const { key } = saved().devices[id]
    expect(await trust.check(id, key, 'wrong wrong wrong')).toBe('gone')
    expect(await trust.check(id, key, PASSWORD)).toBe('gone')
    expect(saved().devices).toEqual({})
  })
  it('may be very long without harm, and nothing but one text is taken', async () => {
    const { peer, key } = await trusted()
    const long = await comes(peer, key)
    long.l.say({ t: 'password', text: 'x'.repeat(200000) })
    expect(await long.l.next()).toEqual({ t: 'password', wrong: true })
    long.l.say({ t: 'password', text: 'x'.repeat(wire.FRAME) })
    expect((await long.l.next()).t).toBe('closed')
    for (const text of [undefined, null, 7, [PASSWORD], { length: 1 }]) {
      const { l } = await comes(peer, key)
      l.say({ t: 'password', text })
      expect((await l.next()).t).toBe('closed')
    }
    // Two at once: the second is out of order.
    const { l } = await comes(peer, key)
    l.say({ t: 'password', text: 'wrong wrong wrong' })
    l.say({ t: 'password', text: PASSWORD })
    expect((await l.next()).t).toBe('closed')
    // On an open line it is out of order as well.
    const live = await comes(peer, key)
    live.l.say({ t: 'password', text: PASSWORD })
    expect((await live.l.next()).t).toBe('welcome')
    live.l.say({ t: 'password', text: PASSWORD })
    await until(live.l.closed)
  })
  it('changed: every open line ends, no ticket is left, the old one is wrong', async () => {
    const { peer, key, l, welcome } = await trusted()
    await act('sharePassword', { text: 'another long password 7' })
    expect(await l.next()).toEqual({ t: 'bye', reason: 'The password was changed.' })
    const { l: next, first } = await comes(peer, key, { ticket: welcome.ticket })
    expect(first).toEqual({ t: 'password' })
    next.say({ t: 'password', text: PASSWORD })
    expect(await next.next()).toMatchObject({ wrong: true })
    next.say({ t: 'password', text: 'another long password 7' })
    expect((await next.next()).t).toBe('welcome')
  })
  it('is refused when it is short or easy, and is nowhere readable', async () => {
    await trusted()
    for (const text of ['', 'elevenchars', 'x'.repeat(257)]) {
      await expect(act('sharePassword', { text })).rejects.toThrow(/^Use \d+ characters/)
    }
    vi.stubEnv('APP_DEVICE_NAME', 'Bernadettes-Workstation')
    const known = [
      'Summer2026!!',
      'Harbour2026!',
      'SummerWinter26',
      'maiJuni!2026',
      'Herbst-2026-!',
      'Workstation-Bernadettes1',
      'Bernadettes2026!',
      'password1234',
      '123456789012',
      'qwertyuiop12',
      'aaaaaaaaaaaa',
      'Director2026!!'
    ]
    for (const text of [...known, 'abcabcabcabc', 'P@ssw0rd2026', 'letmeinletmein']) {
      expect(easy(text, ['Bernadettes-Workstation'])).toBe(true)
      await expect(act('sharePassword', { text })).rejects.toThrow('easy to guess')
    }
    for (const text of [PASSWORD, 'Grüße aus Köln am Rhein', 'k7#mQ2vx!9Lp']) {
      expect(easy(text)).toBe(false)
    }
    await written()
    const all = [
      ...readdirSync(dir.root).map((name) => readFileSync(join(dir.root, name), 'utf8')),
      ...audit,
      JSON.stringify(state())
    ].join('\n')
    expect(all).not.toContain(PASSWORD)
    const { salt, hash } = saved().password
    expect(JSON.stringify(state())).not.toContain(hash)
    expect(JSON.stringify(state())).not.toContain(salt)
  })
  it('is the same however the system puts its letters together', async () => {
    const trust = trustStore()
    await trust.setPassword('Grüße aus Köln'.normalize('NFD'))
    await trust.trust('a'.repeat(16), { name: 'Mac', key: 'k', write: false })
    expect(await trust.check('a'.repeat(16), 'k', 'Grüße aus Köln'.normalize('NFC'))).toBe('right')
  })
  it('missing or damaged in the file lets nobody in', async () => {
    const { id } = await trusted()
    await act('shareStop')
    await written()
    const { key } = saved().devices[id]
    const good = readFileSync(file(), 'utf8')
    for (const change of [
      (v: any) => delete v.password,
      (v: any) => (v.password = { salt: '', hash: '' }),
      (v: any) => (v.password.hash = 5),
      (v: any) => (v.devices[id].ends = 'never'),
      (v: any) => (v.devices[id].wrong = null),
      (v: any) => (v.devices = [])
    ]) {
      writeFileSync(file(), good)
      edit(change)
      const trust = trustStore()
      expect(trust.find(id, key)).toBeUndefined()
      expect(await trust.check(id, key, PASSWORD)).toBe('gone')
    }
    for (const text of [
      '{"devices":',
      'null',
      '[]',
      '5',
      '"x"',
      '{"devices":{"a":null},"visits":[null]}'
    ]) {
      writeFileSync(file(), text)
      expect(trustStore().state()).toMatchObject({ password: false, devices: [], stay: false })
    }
    writeFileSync(join(dir.root, 'remote-host.json'), 'null')
    expect(hostStore().key).toContain('PRIVATE KEY')
  })
})
describe('trust', () => {
  it('ends three calendar months after the day it was given, an open line included', async () => {
    const at = (text: string) => new Date(text).getTime()
    expect(threeMonths(at('2026-12-24T14:00:00'))).toBe(at('2027-03-24T14:00:00'))
    expect(threeMonths(at('2026-11-30T09:00:00'))).toBe(at('2027-02-28T09:00:00'))
    const { peer, key, l } = await trusted()
    const { ends } = state().trust.devices[0]
    expect(ends).toBe(threeMonths(state().trust.devices[0].added))
    vi.spyOn(Date, 'now').mockReturnValue(ends)
    await until(l.closed, 8000)
    expect((await comes(peer, key)).first.t).toBe('refused')
    // The clock put back does not bring it back, not even after a restart.
    vi.restoreAllMocks()
    await written()
    expect(trustStore().state().devices).toEqual([])
    expect((await comes(peer, key)).first.t).toBe('refused')
  }, 20000)
  it('does not last longer when the clock is put back', async () => {
    const { id } = await trusted()
    await written()
    const { key, last } = saved().devices[id]
    const month = 30 * 86400000
    vi.spyOn(Date, 'now').mockReturnValue(last + 2 * month)
    const trust = trustStore()
    expect(trust.find(id, key)).toBeDefined()
    trust.tick(true)
    await written()
    vi.spyOn(Date, 'now').mockReturnValue(last + month)
    for (const t of [trust, trustStore()]) {
      expect(t.find(id, key)).toBeUndefined()
      expect(t.state().clock).toBe(true)
      expect(await t.check(id, key, PASSWORD)).toBe('gone')
    }
    // The person here says that this is the time.
    await trust.setPassword(PASSWORD)
    expect(trust.state().clock).toBe(false)
    expect(trust.find(id, key)).toBeDefined()
  })
  it('removed: the line ends at once, and the right password opens nothing', async () => {
    const { peer, key, id, l, welcome } = await trusted()
    const { l: asked } = await comes(peer, key)
    await act('shareRemove', { id })
    expect(await l.next()).toEqual({ t: 'bye', reason: 'This device was removed.' })
    asked.say({ t: 'password', text: PASSWORD })
    expect((await asked.next()).t).toMatch(/bye|closed/)
    for (const more of [{}, { ticket: welcome.ticket }]) {
      expect((await comes(peer, key, more)).first.t).toBe('refused')
    }
    await written()
    expect(saved().devices).toEqual({})
  })
  // One test each: a password check takes a second on a slow computer, and three rounds in one test met its limit.
  it.each(['shareRemove', 'sharePassword', 'shareStop'])(
    '%s: a device that does not close its line is off the list at once, and nothing it sends counts',
    async (end) => {
      const { id, l } = await trusted()
      // It reads no more, so it never answers that the line is to be closed; it goes on sending.
      l.ws.pause()
      await act(end, { id, text: 'another long password 7' })
      l.say({ t: 'cmd', n: 1, c: { action: 'send', id: 'x', text: 'late' } })
      const { guests } = state()
      await new Promise((r) => setTimeout(r, 1500))
      expect(ran).toEqual([])
      expect(guests).toEqual([])
    }
  )
  it('removed while its password is being checked does not get in', async () => {
    const { peer, key, id, l } = await trusted()
    l.ws.terminate()
    const { l: asked } = await comes(peer, key)
    asked.say({ t: 'password', text: PASSWORD })
    await until(() => saved().devices[id].wrong === 1)
    await act('shareRemove', { id })
    await until(asked.closed)
    expect(asked.got.some((m) => m.t === 'welcome')).toBe(false)
  })
  it('to look only is no more than that, whatever the share allows', async () => {
    const { id, l, welcome } = await trusted({ write: false })
    expect(welcome.rights).toBe('view')
    expect(state().rights).toBe('full')
    for (const action of ['send', 'input', 'stop', 'attachment', 'manager']) {
      expect(
        await l.command({ action, id: 'x', text: 'x', bytes: { $bytes: 'AA==' } })
      ).toMatchObject({ ok: false, error: 'View only: you can look here, not write.' })
    }
    expect((await l.command({ action: 'sample' })).ok).toBe(true)
    await act('shareWrite', { id, write: true })
    expect((await l.command({ action: 'send', id: 'x', text: 'x' })).ok).toBe(true)
    // The lower of the two counts, at each command.
    await act('shareRights', { text: 'view' })
    expect((await l.command({ action: 'send', id: 'x', text: 'x' })).ok).toBe(false)
    expect(ran.map((c) => c.action)).toEqual(['sample', 'send'])
    l.say({ t: 'part', i: 0, last: false, d: 'AAAA' })
    await until(l.closed)
  })
  it('taken away or removed holds also when the file cannot be written', async () => {
    const { peer, key, id, l } = await trusted()
    await written()
    const folder = dir.root
    dir.root = join(folder, 'remote-trust.json')
    await expect(act('shareWrite', { id, write: false })).rejects.toThrow('This holds now')
    expect((await l.command({ action: 'send', id: 'x', text: 'x' })).ok).toBe(false)
    await expect(act('shareWrite', { id, write: true })).rejects.toThrow('could not be saved')
    expect((await l.command({ action: 'send', id: 'x', text: 'x' })).ok).toBe(false)
    await expect(act('sharePassword', { text: 'another long password 7' })).rejects.toThrow()
    expect((await l.next()).t).not.toBe('welcome')
    await until(l.closed)
    await expect(act('shareRemove', { id })).rejects.toThrow('This holds now')
    dir.root = folder
    expect((await comes(peer, key)).first.t).toBe('refused')
  })
  it('taken away while a change is being saved stays taken, whether that is saved or not', async () => {
    const { id, l } = await trusted({ write: false })
    // Given and taken in one moment: the later word counts, on the open line as well.
    await Promise.all([
      act('shareWrite', { id, write: true }),
      act('shareWrite', { id, write: false })
    ])
    expect((await l.command({ action: 'send', id: 'x', text: 'x' })).ok).toBe(false)
    expect(state().trust.devices[0].write).toBe(false)
    await act('shareWrite', { id, write: true })
    await written()
    const { key } = saved().devices[id]
    const trust = trustStore()
    const folder = dir.root
    dir.root = join(folder, 'remote-trust.json')
    const given = { name: 'Laptop', key, write: true }
    for (const take of [() => trust.write(id, false), () => trust.remove(id)]) {
      for (const give of [() => trust.write(id, true), trust.seen, () => trust.stay(true)]) {
        await Promise.allSettled([give(), take()])
        expect(trust.find(id, key)?.write).toBeFalsy()
      }
    }
    await Promise.allSettled([trust.trust(id, given), trust.remove(id)])
    dir.root = folder
    await trust.trust(id, given)
    dir.root = join(folder, 'remote-trust.json')
    // Trusted anew, and its right taken before that was saved: the older entry has it no more either.
    await Promise.allSettled([trust.trust(id, given), trust.write(id, false)])
    expect(trust.find(id, key)?.write).toBe(false)
    await trust.remove(id).catch(() => undefined)
    dir.root = folder
    expect(trust.find(id, key)).toBeUndefined()
    expect(trust.staying()).toBe(false)
  })
  it('a link made while the share is to look only never lets a device write', async () => {
    await act('shareStart', { text: '127.0.0.1', name: 'view', force: true, write: true })
    const { secret, ...peer } = link()
    await act('shareRights', { text: 'full' })
    expect((await comes(peer, newKey(), { secret })).first).toMatchObject({ rights: 'view' })
  })
  it('of a device that connects twice: the older line ends and home is told', async () => {
    const { peer, key, l } = await trusted()
    const { l: second } = await comes(peer, key)
    expect(l.closed()).toBe(false)
    second.say({ t: 'password', text: PASSWORD })
    expect((await second.next()).t).toBe('welcome')
    expect(await l.next()).toMatchObject({ t: 'bye' })
    expect(state().trust.visits.at(-1)).toMatchObject({ name: 'Laptop', twice: true })
    expect(state().guests).toHaveLength(1)
  })
})
it('a device that reads nothing is cut before what waits for it fills the memory', async () => {
  const { l } = await trusted({ write: false })
  screen = 'x'.repeat(1000000)
  ;(l.ws as unknown as { _socket: TLSSocket })._socket.pause()
  for (let n = 0; n < 120; n++) {
    l.say({ t: 'cmd', n, c: { action: 'attach', id: 's' } })
  }
  await until(() => !state().guests.length)
  expect(audit.filter((line) => line.includes('takes nothing'))).toHaveLength(1)
  // Not at the first few: a slow line may have some waiting.
  expect(ran.length).toBeGreaterThan(30)
})
it('a computer let in once: an hour without input or a day ends it, and only a new link helps', async () => {
  for (const idle of [true, false]) {
    if (!state().on) {
      await act('shareStart', { text: '127.0.0.1' })
    } else {
      await act('shareLink')
    }
    const key = newKey()
    const { secret, ...peer } = link()
    const { l } = await comes(peer, key, { secret })
    const id = state().asking!.device
    await act('shareCode', { id, text: l.code })
    await act('shareAnswer', { id, text: 'once', write: true })
    const { ticket } = await l.next()
    const now = Date.now()
    let ahead = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now + ahead)
    // Input keeps it for less than a day, not longer.
    for (; ahead < (idle ? 1 : 24) * 3000000; ahead += 3000000) {
      await l.command({ action: 'send', id: 'x', text: 'x' })
    }
    ahead += idle ? 3000000 : 86400000 - ahead
    if (!idle) {
      await l.command({ action: 'send', id: 'x', text: 'x' })
      ahead += 1000
    }
    l.say({ t: 'ping', n: 1 })
    await until(l.closed, 7000)
    expect(l.got.at(-1)).toMatchObject({ t: 'bye', reason: expect.stringContaining('new link') })
    expect((await comes(peer, key, { ticket })).first.t).toBe('refused')
    vi.restoreAllMocks()
  }
}, 30000)
describe('the last connections', () => {
  it('of one device never push out those of the others', async () => {
    const trust = trustStore()
    trust.visit('a', 'Phone', true)
    for (let i = 0; i < 60; i++) {
      trust.visit('b', `Laptop ${i}`, false)
    }
    trust.visit('c', 'Tablet', false)
    const { visits } = trust.state()
    expect(visits).toHaveLength(30)
    expect(visits[0].name).toBe('Phone')
    expect(visits.slice(-2).map((v) => v.name)).toEqual(['Laptop 59', 'Tablet'])
  })
  it('call a trusted device by the name it was trusted under', async () => {
    const { peer, key } = await trusted()
    const l = await line(peer)
    l.hello(key, {}, 'Somebody else')
    await l.next()
    l.say({ t: 'password', text: PASSWORD })
    await l.next()
    expect(state().trust.visits.at(-1)!.name).toBe('Laptop')
    expect(state().guests).toMatchObject([{ name: 'Laptop' }])
  })
})
it('a link ends after ten minutes also when the clock is put back', async () => {
  await act('shareStart', { text: '127.0.0.1' })
  const { secret, ...peer } = link()
  const [now, ran] = [Date.now(), performance.now()]
  vi.spyOn(Date, 'now').mockImplementation(() => now - 3600000)
  vi.spyOn(performance, 'now').mockImplementation(() => ran + wire.LINK_LIFE + 1000)
  expect(state().link).toBeUndefined()
  const l = await line(peer)
  l.hello(newKey(), { secret })
  expect(await l.next()).toMatchObject({ t: 'refused', reason: expect.stringContaining('expired') })
})
it('says that the key of this computer lies readable in a file, also after a restart', async () => {
  const safe = {
    gap: () => undefined,
    seal: (text: string) => Buffer.from(text).toString('base64'),
    open: (sealed: string) => Buffer.from(sealed, 'base64').toString()
  }
  expect(state().openKey).toBe(false)
  await act('shareStart', { text: '127.0.0.1' })
  expect(state().openKey).toBe(true)
  host.stop()
  open()
  expect(state().openKey).toBe(true)
  // A keyring is there now: the key moves into it.
  host.stop()
  host = remoteHost(
    { changed: () => {}, audit: () => {}, left: () => {}, run: async () => undefined },
    safe
  )
  await act('shareStart', { text: '127.0.0.1' })
  expect(state().openKey).toBe(false)
})
describe('stopping while it cannot be saved', () => {
  const reachable = async () => {
    await trusted()
    await act('shareStay', { force: true })
    await written()
  }
  const restart = async () => {
    host.stop()
    open()
    await host.start()
  }
  it('is said, tried again, and a restart does not bring the share back', async () => {
    await reachable()
    // Nothing can be written over the file.
    const next = join(dir.root, 'remote-trust.json.next')
    mkdirSync(next)
    await expect(act('shareStop')).rejects.toThrow('Sharing has stopped, but')
    expect(state().on).toBe(false)
    expect(Object.values(saved().shares)).toMatchObject([{ on: true }])
    rmdirSync(next)
    await restart()
    expect(state().on).toBe(false)
    // Shared anew and saved: from then on it counts again.
    await act('shareStart', { text: '127.0.0.1' })
    await written()
    host.stop()
    await written()
    await restart()
    expect(state().on).toBe(true)
    mkdirSync(next)
    await expect(act('shareStop')).rejects.toThrow('Sharing has stopped, but')
    rmdirSync(next)
    await until(() => Object.values<any>(saved().shares)[0].on === false, 8000)
    // The small file goes right after the large one was saved.
    await until(() => !readdirSync(dir.root).includes('remote-trust-unsaved.json'))
  }, 20000)
  it('holds for a removed device as well', async () => {
    const { id } = await trusted()
    const { key } = saved().devices[id]
    await written()
    const next = join(dir.root, 'remote-trust.json.next')
    mkdirSync(next)
    await expect(act('shareRemove', { id })).rejects.toThrow('This holds now')
    expect(saved().devices).toHaveProperty(id)
    rmdirSync(next)
    expect(trustStore().find(id, key)).toBeUndefined()
    expect(trustStore().state()).toMatchObject({ password: true, devices: [] })
    // Given at the same moment and not saved either: that did not happen, at the next start as well.
    const trust = trustStore()
    mkdirSync(next)
    const given = { name: 'New', key: 'k', write: true }
    const both = [trust.remove(id), trust.trust('b'.repeat(16), given)]
    expect((await Promise.allSettled(both)).map((r) => r.status)).toEqual(['rejected', 'rejected'])
    rmdirSync(next)
    expect(trustStore().state().devices).toEqual([])
    writeFileSync(join(dir.root, 'remote-trust-unsaved.json'), '{"pass')
    expect(trustStore().state()).toMatchObject({ password: false, devices: [], stay: false })
  })
  it('holds where the file is only held, until it is saved after all', async () => {
    const { id } = await trusted()
    const { key } = saved().devices[id]
    await written()
    const next = join(dir.root, 'remote-trust.json.next')
    writeFileSync(next, '', { mode: 0o400 })
    // An older change waits for the file already.
    void act('shareSeen').catch(() => undefined)
    await expect(act('shareRemove', { id })).rejects.toThrow('This holds now')
    expect(trustStore().find(id, key)).toBeUndefined()
    chmodSync(next, 0o600)
    await written()
    await until(() => !readdirSync(dir.root).includes('remote-trust-unsaved.json'))
    expect(saved().devices).toEqual({})
  }, 30000)
  it('and nothing is shared by itself that was switched off while that waited', async () => {
    await reachable()
    host.stop()
    chmodSync(dir.root, 0o500)
    try {
      open()
      void host.start()
      await act('shareStay', { force: false }).catch(() => undefined)
    } finally {
      chmodSync(dir.root, 0o700)
    }
    await written()
    await new Promise((r) => setTimeout(r, 500))
    expect(state().on).toBe(false)
  }, 20000)
  it('is said within seconds where the file is only held, and nothing is shared as long as that lasts', async () => {
    await reachable()
    chmodSync(dir.root, 0o500)
    try {
      await expect(act('shareStop')).rejects.toThrow('Sharing has stopped, but')
      host.stop()
      open()
      void host.start()
      await new Promise((r) => setTimeout(r, 1500))
      expect(state().on).toBe(false)
    } finally {
      chmodSync(dir.root, 0o700)
    }
  }, 20000)
})
describe('a break of the line', () => {
  it('of two minutes is the same connection: once, and with the key of the device', async () => {
    const { peer, key, id, welcome } = await trusted()
    const visits = state().trust.visits.length
    host.cut()
    await until(() => audit.some((line) => line.includes(' disconnected; ')))
    // Its rights may have changed meanwhile.
    await act('shareWrite', { id, write: false })
    const thief = await comes(peer, newKey(), { ticket: 'y'.repeat(32) })
    expect(thief.first.t).toBe('refused')
    const { l, first } = await comes(peer, key, { ticket: welcome.ticket })
    expect(first).toMatchObject({ t: 'welcome', rights: 'view' })
    expect(first.ticket).not.toBe(welcome.ticket)
    expect(state().trust.visits).toHaveLength(visits)
    expect((await comes(peer, key, { ticket: welcome.ticket })).first.t).toBe('password')
    // With another key the ticket is no use, and spent.
    host.cut()
    await until(l.closed)
    expect((await comes(peer, newKey(), { ticket: first.ticket })).first.t).toBe('refused')
    expect((await comes(peer, key, { ticket: first.ticket })).first.t).toBe('password')
  })
  it('is measured right when the clock of this computer is put back meanwhile', async () => {
    const { peer, key, welcome } = await trusted()
    host.cut()
    await until(() => audit.some((line) => line.includes(' disconnected; ')))
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now - 5000)
    expect((await comes(peer, key, { ticket: welcome.ticket })).first.t).toBe('welcome')
    // The time without input goes on as well, however far the clock is behind.
    const m = moment()
    const ran = performance.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now - 86400000)
    vi.spyOn(performance, 'now').mockImplementation(() => ran + 3700000)
    expect(past(m)).toBeGreaterThan(3600000)
  })
  it('of more than that asks for the password, and so does another share', async () => {
    const { peer, key, welcome } = await trusted()
    host.cut()
    await until(() => audit.some((line) => line.includes(' disconnected; ')))
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + 125000)
    expect((await comes(peer, key, { ticket: welcome.ticket })).first.t).toBe('password')
  })
  it('an hour without input or a day: asked again; what a window sends by itself does not count', async () => {
    const { peer, key, l } = await trusted()
    const now = Date.now()
    let ahead = 3000000
    vi.spyOn(Date, 'now').mockImplementation(() => now + ahead)
    l.say({ t: 'ping', n: 1 })
    await until(() => l.got.some((m) => m.t === 'pong'))
    await l.command({ action: 'send', id: 'x', text: 'x' })
    await l.command({ action: 'sample' })
    ahead += 3000000
    // Fifty minutes later, less than an hour after the last input: it stays.
    await l.command({ action: 'sample' })
    await new Promise((r) => setTimeout(r, 5200))
    expect(l.closed()).toBe(false)
    ahead += 900000
    await l.command({ action: 'history', id: 'x', after: 4 })
    // What a terminal answers to its program by itself.
    await l.command({ action: 'input', id: 's', text: '\u001bP1$r0m\u001b\\' })
    await l.command({ action: 'input', id: 's', text: '\u001b[I' })
    await until(l.closed, 6000)
    const ticket = l.got.find((m) => m.t === 'welcome')!.ticket
    expect((await comes(peer, key, { ticket })).first).toEqual({ t: 'password' })
  }, 25000)
})
describe('after a restart', () => {
  const restart = async () => {
    host.stop()
    await written()
    open()
    await host.start()
  }
  it('it is shared on another port when something else has taken the one from before', async () => {
    const { peer } = await trusted()
    await act('shareStay', { force: true })
    host.stop()
    await written()
    const other = createServer()
    await new Promise<void>((done) => other.listen(peer.port, peer.host, done))
    open()
    await host.start()
    expect(state()).toMatchObject({ on: true })
    expect(state().port).toBeGreaterThan(0)
    expect(state().port).not.toBe(peer.port)
    await new Promise((done) => other.close(done))
  })
  it('the port is that of the share that is on, not of one that was stopped before', async () => {
    const trust = trustStore()
    await trust.stay(true)
    const kept = { rights: 'full' as const, address: '127.0.0.1' }
    await trust.keep('stopped', { ...kept, id: 'a'.repeat(12), on: false, port: 40001 })
    await trust.keep('shared', { ...kept, id: 'b'.repeat(12), on: true, port: 40002 })
    expect(trustStore().port('127.0.0.1')).toBe(40002)
    await trust.keep('shared', { ...kept, id: 'b'.repeat(12), on: false, port: 40002 })
    expect(trustStore().port('127.0.0.1')).toBe(40002)
  })
  it('nothing is shared by itself unless that was chosen', async () => {
    await trusted()
    await restart()
    expect(state()).toMatchObject({ on: false, port: 0 })
  })
  it('it is reachable for trusted devices only: no link, nobody new, nobody asked about', async () => {
    const { key, peer } = await trusted()
    await act('shareStay', { force: true })
    await restart()
    expect(state()).toMatchObject({ on: true, link: undefined, trust: { stay: true } })
    // The other computer knows only the address and port it came to before.
    expect(state().port).toBe(peer.port)
    const here = peer
    const { l, first } = await comes(here, key)
    expect(first).toEqual({ t: 'password' })
    l.say({ t: 'password', text: PASSWORD })
    expect((await l.next()).t).toBe('welcome')
    for (const more of [{}, { secret: 's'.repeat(22) }]) {
      expect((await comes(here, newKey(), more)).first.t).toBe('refused')
    }
    expect(state().asking).toBeUndefined()
    // What the person has not seen is still said after the next start.
    const { fresh } = state().trust
    expect(fresh).toBeGreaterThan(1)
    await restart()
    expect(state().trust.fresh).toBe(fresh)
    await act('shareSeen')
    await restart()
    expect(state().trust.fresh).toBe(0)
  })
  it('not what the person stopped or closed, and not with nobody left who is trusted', async () => {
    const { id } = await trusted()
    await act('shareStay', { force: true })
    await act('shareStop')
    await restart()
    expect(state().on).toBe(false)
    await act('shareStart', { text: '127.0.0.1' })
    await restart()
    expect(state().on).toBe(true)
    host.end('run-1')
    await restart()
    expect(state().on).toBe(false)
    await act('shareStart', { text: '127.0.0.1' })
    await act('shareRemove', { id })
    await restart()
    expect(state().on).toBe(false)
  })
})
describe('a guest and the settings of this computer', () => {
  const allowed =
    'answer approve attach attachChat attachment breakdown cancel configure continue history holdQueue input limits manager models optimize preview recall reload remove rename requeue retrySubmit retryTerminal sample send size slash start stop typing unqueue warm'.split(
      ' '
    )
  /** Every action any file of the app names. */
  const actions = () => {
    const found = new Set<string>()
    for (const name of readdirSync(__dirname)) {
      if (/\.tsx?$/.test(name) && !name.includes('.test.')) {
        const text = readFileSync(join(__dirname, name), 'utf8')
        const forms =
          /(?:action(?:: | === | !== )|case |send\(|tell\(|share\(|say\(|run\()'([A-Za-z]+)'/g
        for (const m of text.matchAll(forms)) {
          found.add(m[1])
        }
      }
    }
    return [...found]
  }
  it('can never send one of them: every action that exists, with all rights', async () => {
    const all = actions()
    for (const own of 'sharePassword shareNewAddress shareStay shareSeen shareWrite shareRemove shareStart shareLink shareRights shareStop shareCode shareAnswer sharePhone settings roles'.split(
      ' '
    )) {
      expect(all).toContain(own)
      expect(allowed).not.toContain(own)
    }
    const { l } = await trusted()
    const before = JSON.stringify(state())
    for (const action of all.filter((a) => !allowed.includes(a))) {
      expect(refusal(action, 'full')).not.toBe('')
      expect(
        await l.command({ action, id: state().devices[0].id, text: 'x', force: true })
      ).toMatchObject({ ok: false })
    }
    expect(ran).toEqual([])
    expect(JSON.stringify(state())).toBe(before)
    for (const action of allowed) {
      expect(refusal(action, 'full')).toBe('')
    }
  }, 20000)
  it('gets nothing about trust, and cannot say that it may write', () => {
    const view = {
      board: { nodes: [], areas: [], run: 'r' },
      share: { trust: 'SECRET' },
      computers: ['SECRET'],
      keyGap: 'SECRET',
      settings: 'SECRET'
    } as unknown as View
    expect(JSON.stringify(cleanView(view))).not.toContain('SECRET')
    expect(cleanCommand({ action: 'send', write: true })).not.toHaveProperty('write')
  })
})
describe('the relay of the settings', () => {
  it('is a host in the internet reached over TLS, or nothing', () => {
    for (const [said, name] of [
      ['', ''],
      ['  ', ''],
      ['https://Relay.Example.com/', 'relay.example.com'],
      ['wss://relay.example.com:8443', 'relay.example.com:8443'],
      ['relay.example.com:443', 'relay.example.com']
    ]) {
      expect(relayName(said)).toBe(name)
      expect(validSettings({ ...initial, relay: name })).toBe(true)
    }
    const bad =
      'http://relay.example.com ws://relay.example.com https://a:b@relay.example.com https://relay.example.com/x https://relay.example.com?x https://relay.example.com#x localhost relay.localhost 127.0.0.1 https://127.0.0.1:80 [::1] relay relay.example.com:0 relay.example.com:70000 -a.example.com a..example.com /run/user/1000/relay.sock file://relay.example.com'
    for (const text of [...bad.split(' '), 'relay.example.com evil.com', undefined, 5, {}]) {
      expect(relayName(text)).toBeUndefined()
    }
    expect(validSettings({ ...initial, relay: 'https://relay.example.com' })).toBe(false)
    expect(validSettings(initial)).toBe(true)
  })
  it('is offered first when there is one, and not at all without; nothing of the surroundings counts', async () => {
    vi.stubEnv('DIRECTOR_RELAY', '/run/user/1000/relay.sock')
    expect(state().addresses.some((a) => a.address === 'relay')).toBe(false)
    await expect(act('shareStart', { text: 'relay' })).rejects.toThrow('Choose one of')
    host.stop()
    const hooks = { changed: vi.fn(), audit: vi.fn(), left: vi.fn(), run: vi.fn() }
    host = remoteHost(hooks, undefined, () => 'relay.example.com')
    expect(state().addresses[0]).toEqual({ address: 'relay', label: 'Works from any network' })
    vi.unstubAllEnvs()
  })
})
describe('the keys of this computer', () => {
  const safe = {
    gap: () => undefined as string | undefined,
    seal: (text: string) => Buffer.from(text).reverse().toString('base64'),
    open: (sealed: string) => Buffer.from(sealed, 'base64').reverse().toString()
  }
  it('are sealed where the system can, moved there once, and never replaced when it cannot open them', () => {
    const path = join(dir.root, 'remote-host.json')
    const plain = hostStore()
    expect(plain.roomKey).not.toBe(plain.key)
    const same = ({ key, roomKey, certificate }: ReturnType<typeof hostStore>) => ({
      key,
      roomKey,
      certificate
    })
    const sealed = hostStore(safe)
    expect(same(sealed)).toEqual(same(plain))
    expect(same(hostStore(safe))).toEqual(same(plain))
    // A new room is sealed as well, and nothing but the room is new.
    sealed.newRoom()
    expect(sealed.roomKey).not.toBe(plain.roomKey)
    expect(same(hostStore(safe))).toEqual({ ...same(plain), roomKey: sealed.roomKey })
    const text = readFileSync(path, 'utf8')
    expect(text).not.toMatch(/PRIVATE KEY|roomKey/)
    expect(() => hostStore({ ...safe, gap: () => 'no keyring' })).toThrow('cannot be opened')
    const broken = () => {
      throw new Error('no')
    }
    expect(() => hostStore({ ...safe, open: broken })).toThrow()
    expect(readFileSync(path, 'utf8')).toBe(text)
  })
})
