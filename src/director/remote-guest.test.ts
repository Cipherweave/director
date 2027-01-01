// The laptop's side against a stand-in home computer: a real TLS door that says what a test tells it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import type { TLSSocket } from 'node:tls'
import type { WebSocket } from 'ws'

const dir = vi.hoisted(() => ({ root: '' }))
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  }
}))
dir.root = mkdtempSync(join(tmpdir(), 'remote-guest-test-'))

import { selfSigned } from './remote-cert'
import { openListener } from './remote-listen'
import { remoteGuest } from './remote-guest'
import { guestStore, type Safe } from './remote-store'
import { fileWork } from './file-writer'
import * as wire from './remote-wire'

const until = async (check: () => unknown, ms = 6000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}
type Said = Record<string, unknown>
const closing: (() => void)[] = []
afterEach(() => {
  closing.splice(0).forEach((close) => close())
  vi.restoreAllMocks()
})

async function home(made = selfSigned(), version: number = wire.VERSION) {
  const share = 'abcDEF123_-x'
  const got: Said[] = []
  const lines: WebSocket[] = []
  const r = wire.freshPart()
  const door = await openListener(
    made,
    '127.0.0.1',
    () => false,
    (_path, _ip, upgrade) => {
      upgrade((ws) => {
        lines.push(ws)
        ws.on('message', (data) => got.push(JSON.parse(data.toString())))
        ws.send(
          JSON.stringify({
            t: 'nonce',
            v: version,
            nonce: 'n'.repeat(32),
            commit: wire.commitOf(r)
          })
        )
      })
      return true
    }
  )
  closing.push(() => door.close())
  const socket = () => (lines.at(-1) as unknown as { _socket: TLSSocket })._socket
  return {
    made,
    got,
    lines,
    door,
    peer: {
      host: '127.0.0.1',
      port: door.port,
      share,
      fingerprint: wire.fingerprintOf(Buffer.from(made.certificate, 'base64'))
    },
    r,
    code: () => wire.codeOf(wire.lineKey(socket()), r, got.at(-1)!.s),
    say: (message: object) => lines.at(-1)!.send(JSON.stringify(message)),
    cut: () => lines.at(-1)!.terminate(),
    last: (t: string) => got.filter((m) => m.t === t).at(-1),
    count: (t: string) => got.filter((m) => m.t === t).length
  }
}
const deviceKey = () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
function guest(peer: wire.Peer, secret?: string, keeps?: boolean) {
  const trusted = vi.fn()
  const g = remoteGuest(
    peer,
    secret,
    deviceKey(),
    'Laptop',
    { view: () => undefined, term: () => undefined, changed: () => undefined, trusted },
    keeps
  )
  closing.push(() => g.close())
  return Object.assign(g, { trusted })
}
const typed = (text: string) => new TextEncoder().encode(text)
const welcome = (ticket?: string) => ({
  t: 'welcome',
  rights: 'view',
  name: 'Studio PC',
  ticket
})

describe('a new device', () => {
  it('shows the code of this very connection, then asks for the password once trusted', async () => {
    const h = await home()
    const g = guest(h.peer, 's'.repeat(22))
    await until(() => h.last('hello'))
    expect(h.last('hello')).toMatchObject({ secret: 's'.repeat(22) })
    expect(h.last('hello')).not.toHaveProperty('keeps')
    const first = h.code()
    expect(g.info.code).toBeUndefined()
    h.say({ t: 'wait', r: h.r })
    await until(() => g.info.state === 'waiting')
    expect(g.info.code).toBe(first)
    // Another connection with the same link has another code.
    const other = guest(h.peer, 's'.repeat(22))
    await until(() => h.count('hello') === 2)
    expect(new Set(h.got.map((m) => m.s)).size).toBe(2)
    h.say({ t: 'wait', r: h.r })
    await until(() => other.info.state === 'waiting')
    expect(other.info.code).toBe(h.code())
    expect(other.info.code).not.toBe(first)
    other.close()
    expect(g.trusted).not.toHaveBeenCalled()
  })
  it('shows no code and goes no further when home’s part is not the promised one', async () => {
    for (const r of [wire.freshPart(), undefined, '', 'x', 7]) {
      const h = await home()
      const g = guest(h.peer, 's'.repeat(22))
      await until(() => h.last('hello'))
      h.say({ t: 'wait', r })
      await until(() => g.info.state === 'ended')
      expect(g.info.reason).toContain('The check of this connection failed')
      expect(g.info.code).toBeUndefined()
    }
  })
  it('takes one promise and one part in a connection', async () => {
    const h = await home()
    const g = guest(h.peer, 's'.repeat(22))
    await until(() => h.last('hello'))
    h.say({ t: 'nonce', v: wire.VERSION, nonce: 'm'.repeat(32), commit: wire.commitOf(h.r) })
    await until(() => g.info.state === 'lost')
    expect(h.count('hello')).toBe(1)
    await until(() => h.count('hello') === 2)
    h.say({ t: 'wait', r: h.r })
    await until(() => g.info.state === 'waiting')
    h.say({ t: 'wait', r: h.r })
    await until(() => g.info.state === 'ended')
  })
  it('says that it cannot keep its key, so that it is not offered trust', async () => {
    const h = await home()
    guest(h.peer, 's'.repeat(22), false)
    await until(() => h.last('hello'))
    expect(h.last('hello')).toMatchObject({ keeps: false })
  })
})

describe('the password', () => {
  it('goes out once, is wiped, and is neither kept nor repeated in an error', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    expect(() => g.password(typed('before anyone asked'))).toThrow('No password is asked')
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    expect(g.trusted).toHaveBeenCalled()
    const bytes = typed('correct horse battery')
    g.password(bytes)
    expect([...bytes].every((b) => b === 0)).toBe(true)
    expect(g.info.checking).toBe(true)
    const second = typed('correct horse battery')
    expect(() => g.password(second)).toThrow(/^No password is asked for right now\.$/)
    expect([...second].every((b) => b === 0)).toBe(true)
    await until(() => h.last('password'))
    expect(h.last('password')).toEqual({ t: 'password', text: 'correct horse battery' })
    h.say(welcome())
    await until(() => g.info.state === 'live')
    expect(JSON.stringify(g.info)).not.toContain('horse')
    expect(g.info).toMatchObject({ checking: undefined, wrong: undefined })
  })
  it('says when it was wrong and holds back until the wait is over', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    g.password(typed('wrong wrong wrong'))
    h.say({ t: 'password', wrong: true, wait: 60 })
    await until(() => g.info.wrong)
    expect(g.info.checking).toBe(false)
    expect(g.info.waitUntil! - Date.now()).toBeGreaterThan(55000)
    expect(() => g.password(typed('the right one now'))).toThrow('Wait until')
    expect(() => g.password(typed(''))).toThrow('Wait until')
    expect(h.count('password')).toBe(1)
    vi.spyOn(Date, 'now').mockReturnValue(g.info.waitUntil! + 1)
    expect(() => g.password(typed(''))).toThrow('Type the password')
    expect(() => g.password(typed('x'.repeat(2000)))).toThrow('Type the password')
    g.password(typed('the right one now'))
    await until(() => h.count('password') === 2)
  })
  it('is asked again on a live connection', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say(welcome())
    await until(() => g.info.state === 'live')
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    await expect(g.send({ action: 'history', id: 'n1' })).rejects.toThrow()
    g.password(typed('correct horse battery'))
    h.say(welcome())
    await until(() => g.info.state === 'live')
  })
})

describe('breaks, refusals and restarts', () => {
  it('spares the password after a short break with a ticket used once, not after a long one', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say(welcome('first-ticket'))
    await until(() => g.info.state === 'live')
    h.cut()
    await until(() => h.count('hello') === 2)
    expect(h.last('hello')).toMatchObject({ ticket: 'first-ticket' })
    h.say(welcome('second-ticket'))
    await until(() => g.info.state === 'live')
    h.cut()
    await until(() => h.count('hello') === 3)
    expect(h.last('hello')).toMatchObject({ ticket: 'second-ticket' })
    // The home computer restarted: it asks for the password, and the ticket is gone.
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    h.cut()
    await until(() => h.count('hello') === 4)
    expect(h.last('hello')).not.toHaveProperty('ticket')
    h.say(welcome('third-ticket'))
    await until(() => g.info.state === 'live')
    const now = Date.now()
    h.cut()
    await until(() => g.info.state === 'lost')
    vi.spyOn(Date, 'now').mockReturnValue(now + 3 * 60000)
    await until(() => h.count('hello') === 5)
    expect(h.last('hello')).not.toHaveProperty('ticket')
  })
  it('asks for the new password when it was changed while open', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say(welcome('a-ticket'))
    await until(() => g.info.state === 'live')
    h.say({ t: 'bye', reason: 'The password was changed.' })
    await until(() => h.count('hello') === 2)
    expect(h.last('hello')).not.toHaveProperty('ticket')
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    expect(g.info.reason).toBe('The password was changed.')
  })
  it('stops for good when it is removed or refused, and says why', async () => {
    for (const [t, reason] of [
      ['bye', 'This device was removed.'],
      ['refused', 'Trust has ended. Ask for a new link.']
    ]) {
      const h = await home()
      const g = guest(h.peer)
      await until(() => h.last('hello'))
      h.say(welcome('a-ticket'))
      await until(() => g.info.state === 'live')
      h.say({ t, reason })
      await until(() => g.info.state === 'ended')
      expect(g.info.reason).toBe(reason)
      await new Promise((r) => setTimeout(r, 1300))
      expect(h.count('hello')).toBe(1)
    }
  })
  it('sends nothing to another computer at the same address', async () => {
    const h = await home()
    const g = guest({ ...h.peer, fingerprint: wire.fingerprintOf(Buffer.from('somebody else')) })
    await until(() => g.info.state === 'ended')
    expect(g.info.reason).toContain('Nothing was sent to it.')
    await new Promise((r) => setTimeout(r, 100))
    expect(h.got).toEqual([])
    expect(h.lines).toEqual([])
    expect(() => g.password(typed('correct horse battery'))).toThrow('No password is asked')
  })
  it('sends nothing to an older version', async () => {
    const h = await home(selfSigned(), wire.VERSION - 1)
    const g = guest(h.peer, 's'.repeat(22))
    await until(() => g.info.state === 'ended')
    expect(g.info.reason).toBe('Update Director on both computers to the same version.')
    await new Promise((r) => setTimeout(r, 100))
    expect(h.got).toEqual([])
  })
})

describe('until the first state is there', () => {
  const state = (sent: number) => ({
    t: 'view',
    from: 0,
    sent,
    steps: [[['board'], { nodes: [], areas: [] }]]
  })
  it('a connection counts as fresh only with a state of its own', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say(welcome('a-ticket'))
    await until(() => g.info.state === 'live')
    expect(g.info.fresh).toBeFalsy()
    h.say(state(1))
    await until(() => g.info.fresh)
    // Asked for the password on the same line it has what it had: only changes come after it.
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    h.say(welcome('b-ticket'))
    await until(() => g.info.state === 'live')
    expect(g.info.fresh).toBe(true)
    h.cut()
    await until(() => h.count('hello') === 2)
    h.say(welcome())
    await until(() => g.info.state === 'live')
    expect(g.info.fresh).toBe(false)
    h.say(state(1))
    await until(() => g.info.fresh)
  })
  it('tries again at once when asked, on one line only', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say(welcome('a-ticket'))
    await until(() => g.info.state === 'live')
    const began = g.info.since
    await new Promise((r) => setTimeout(r, 5))
    g.retry()
    g.retry()
    expect(g.info.state).toBe('connecting')
    expect(g.info.since).toBeGreaterThan(began)
    await until(() => h.count('hello') === 2)
    expect(h.last('hello')).toMatchObject({ ticket: 'a-ticket' })
    await new Promise((r) => setTimeout(r, 300))
    expect(h.count('hello')).toBe(2)
    h.say(welcome())
    h.say(state(1))
    await until(() => g.info.fresh)
    // With all of it there, or while a person is asked, there is nothing to try again.
    g.retry()
    expect(g.info.state).toBe('live')
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    g.retry()
    expect(g.info.state).toBe('password')
  })
  it('can be tried again after the other computer ended it', async () => {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say({ t: 'bye', reason: 'The other computer closed Director.' })
    await until(() => g.info.state === 'ended')
    g.retry()
    await until(() => h.count('hello') === 2)
    h.say(welcome())
    await until(() => g.info.state === 'live')
    expect(g.info.reason).toBeUndefined()
  })
})

describe('what this computer keeps', () => {
  const safe: Safe = {
    gap: () => undefined,
    seal: (text) => Buffer.from(text).reverse().toString('base64'),
    open: (sealed) => Buffer.from(sealed, 'base64').reverse().toString()
  }
  const none: Safe = { ...safe, gap: () => 'No keyring.' }
  const file = () => join(dir.root, 'remote-guest.json')
  const written = () => readFileSync(file(), 'utf8')
  const saved = () => fileWork(file(), async () => {})
  const fresh = () => rmSync(file(), { force: true })
  const computer = {
    id: 'f'.repeat(43),
    name: 'Studio PC',
    peer: { host: '192.168.1.20', port: 5000, share: 'a'.repeat(12), fingerprint: 'f'.repeat(43) }
  }

  it('does not ask the system for anything until a key is needed', () => {
    fresh()
    const gap = vi.fn(() => undefined)
    const store = guestStore({ ...safe, gap })
    store.computers()
    store.tabs()
    expect(gap).not.toHaveBeenCalled()
    store.key()
    expect(gap).toHaveBeenCalledTimes(1)
  })
  it('keeps the key only sealed, and the computers that trust it, over a restart', async () => {
    fresh()
    const store = guestStore(safe)
    const key = wire.publicText(store.key())
    await store.remember(computer)
    await store.remember({ ...computer, name: 'Studio' })
    await saved()
    expect(written()).not.toContain('PRIVATE KEY')
    const after = guestStore(safe)
    expect(wire.publicText(after.key())).toBe(key)
    expect(after.computers()).toEqual([{ ...computer, name: 'Studio' }])
    await after.forget(computer.id)
    await saved()
    expect(guestStore(safe).computers()).toEqual([])
  })
  it('makes its key without waiting for the drive, and it is on disk soon after', async () => {
    fresh()
    const store = guestStore(safe)
    const pem = store.key().export({ format: 'pem', type: 'pkcs8' })
    expect(existsSync(file())).toBe(false)
    await saved()
    expect(guestStore(safe).key().export({ format: 'pem', type: 'pkcs8' })).toBe(pem)
  })
  it('moves a readable key of an older version over once and removes it', async () => {
    fresh()
    const pem = deviceKey().export({ format: 'pem', type: 'pkcs8' }).toString()
    writeFileSync(file(), JSON.stringify({ key: pem, tabs: [] }))
    const store = guestStore(safe)
    await saved()
    expect(written()).not.toContain('PRIVATE KEY')
    expect(JSON.parse(written())).not.toHaveProperty('key')
    const same = store.key().export({ format: 'pem', type: 'pkcs8' }).toString()
    expect(same).toBe(pem)
    expect(guestStore(safe).key().export({ format: 'pem', type: 'pkcs8' })).toBe(pem)
  })
  it('writes no key and remembers no computer where there is no safe storage', async () => {
    fresh()
    const pem = deviceKey().export({ format: 'pem', type: 'pkcs8' }).toString()
    writeFileSync(file(), JSON.stringify({ key: pem, tabs: [] }))
    const store = guestStore(none)
    await saved()
    expect(store.gap()).toBe('No keyring.')
    expect(written()).not.toContain('PRIVATE KEY')
    store.key()
    await store.remember(computer)
    await saved()
    expect(store.computers()).toEqual([])
    expect(written()).not.toContain('PRIVATE KEY')
    expect(JSON.parse(written())).not.toHaveProperty('sealed')
  })
  it('leaves a key it cannot open where it is, until no computer needs it', async () => {
    fresh()
    const first = guestStore(safe)
    first.key()
    await first.remember(computer)
    await saved()
    const sealed = JSON.parse(written()).sealed
    const locked: Safe = {
      ...safe,
      open: () => {
        throw new Error('locked')
      }
    }
    const store = guestStore(locked)
    expect(store.gap()).toContain('cannot be opened')
    store.key()
    await store.keep([])
    await saved()
    expect(JSON.parse(written()).sealed).toBe(sealed)
    await store.forget(computer.id)
    expect(store.gap()).toBeUndefined()
    store.key()
    await saved()
    expect(JSON.parse(written()).sealed).not.toBe(sealed)
  })
})

describe('a computer that means harm', () => {
  const node = { id: 'a', name: 'A', agent: 'claude', state: 'Idle' }
  const view = (more: object) => [[['board'], { nodes: [node], areas: [], ...more }]]
  async function live() {
    const h = await home()
    const g = guest(h.peer)
    await until(() => h.last('hello'))
    h.say(welcome())
    await until(() => g.info.state === 'live')
    h.say({ t: 'view', from: 0, sent: 1, steps: view({}) })
    h.say({ t: 'rights', rights: 'full' })
    await until(() => g.info.rights === 'full')
    expect(g.info.state).toBe('live')
    return { h, g }
  }
  it.each([
    ['an update without its number', { from: 0, steps: view({}) }],
    ['one that only claims to be whole', { from: '', sent: 2, steps: view({}) }],
    ['one that was there already', { from: 0, sent: 1, steps: view({}) }],
    ['areas that are no list', { from: 0, sent: 2, steps: view({ areas: {} }) }],
    [
      'an area without its checks',
      { from: 0, sent: 2, steps: view({ areas: [{ id: 'a', name: 'A' }] }) }
    ],
    [
      'a task that is none',
      { from: 0, sent: 2, steps: view({ areas: [{ id: 'a', name: 'A', checks: [null] }] }) }
    ],
    [
      'a list with a made-up length',
      { from: 1, sent: 2, steps: [[['board', 'nodes'], 2e8, 0, []]] }
    ],
    ['the same agent twice', { from: 1, sent: 2, steps: view({ nodes: [node, { ...node }] }) }],
    [
      'something thousands deep',
      {
        from: 1,
        sent: 2,
        steps: Array.from({ length: 60 }, (_, i) => [
          ['plan', ...Array(i).fill('a')],
          JSON.parse('{"a":'.repeat(20) + '{}' + '}'.repeat(20))
        ])
      }
    ],
    ['more gone than there is', { from: 1, sent: 2, steps: [[['board', 'nodes'], 0, 2e8, []]] }],
    ['a length as a value', { from: 1, sent: 2, steps: [[['board', 'areas', 'length'], 2e8]] }],
    ['a place far behind the end', { from: 1, sent: 2, steps: [[['board', 'nodes', 2e8], node]] }],
    ['a place on the way there', { from: 1, sent: 2, steps: [[['board', 'nodes', 2e8, 'x'], 1]] }],
    ['ended agents that are no list', { from: 0, sent: 2, steps: view({ finished: {} }) }],
    ['an agent that is none', { from: 0, sent: 2, steps: view({ nodes: [null] }) }],
    [
      'a name that is no word',
      { from: 0, sent: 2, steps: view({ nodes: [{ ...node, name: {} }] }) }
    ]
  ])('gets no further with %s', async (_, message) => {
    const { h, g } = await live()
    h.say({ t: 'view', ...message })
    await until(() => g.info.state !== 'live')
  })
  it('is not known by what it says itself, only by a password it took', async () => {
    const h = await home()
    const g = guest(h.peer, 's'.repeat(22))
    await until(() => h.last('hello'))
    h.say({ t: 'wait', r: h.r })
    h.say(welcome())
    await until(() => g.info.state === 'live')
    expect(g.info.admitted).toBeFalsy()
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    g.password(typed('correct horse battery'))
    h.say({ t: 'password', wrong: true })
    await until(() => g.info.wrong)
    h.say(welcome())
    await until(() => g.info.state === 'live')
    expect(g.info.admitted).toBeFalsy()
    h.say({ t: 'password' })
    await until(() => g.info.state === 'password')
    g.password(typed('correct horse battery'))
    h.say(welcome())
    await until(() => g.info.state === 'live')
    expect(g.info.admitted).toBe(true)
  })
  it('cannot fill the memory here with one small message', async () => {
    const { h, g } = await live()
    const { gzipSync } = await import('node:zlib')
    const many = `{"t":"view","from":0,"sent":2,"steps":[${'[],'.repeat(6000000)}0]}`
    h.lines.at(-1)!.send(gzipSync(many))
    await until(() => g.info.state !== 'live')
  })
  it('cannot hold it up with many tiny changes of a long list', async () => {
    const { h, g } = await live()
    const { gzipSync } = await import('node:zlib')
    const list = `[["board","x"],[${'0,'.repeat(1000000)}0]]`
    const steps = `[${list}${',[["board","x"],0,0,[]]'.repeat(100000)}]`
    const at = performance.now()
    h.lines.at(-1)!.send(gzipSync(`{"t":"view","from":1,"sent":2,"steps":${steps}}`))
    await until(() => g.info.state !== 'live')
    expect(performance.now() - at).toBeLessThan(5000)
  }, 60000)
  it.each(['many small changes of a long list', 'much to unpack'])(
    'cannot keep this computer busy with %s, also not over a new line',
    async (kind) => {
      const { h, g } = await live()
      const { gzipSync } = await import('node:zlib')
      if (kind === 'much to unpack') {
        const big = gzipSync(JSON.stringify({ t: 'pong', x: 'a'.repeat(120000000) }))
        // More than a fast computer unpacks in the 12 seconds it allows: 100 were too few for one.
        for (let i = 0; i < 400; i++) {
          h.lines.at(-1)!.send(big)
        }
      } else {
        const list = `[["board","x"],[${'0,'.repeat(1000000)}0]]`
        h.lines.at(-1)!.send(gzipSync(`{"t":"view","from":1,"sent":2,"steps":[${list}]}`))
        const steps = Array(9).fill([['board', 'x'], 0, 0, []])
        for (let i = 2; i < 1000; i++) {
          h.say({ t: 'view', from: i, sent: i + 1, steps })
        }
      }
      await until(() => g.info.state === 'lost', 30000)
      // For the rest of this minute it is not even answered on a new line.
      const { length } = h.lines
      const hellos = h.count('hello')
      await until(() => h.lines.length > length + 1, 20000)
      expect(g.info.state).not.toBe('live')
      expect(h.count('hello')).toBe(hellos)
    },
    60000
  )
})
