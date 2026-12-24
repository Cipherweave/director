import { describe, expect, it, vi, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { X509Certificate, generateKeyPairSync, createPublicKey } from 'node:crypto'

const dir = vi.hoisted(() => ({ root: '' }))
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  }
}))
dir.root = mkdtempSync(join(tmpdir(), 'remote-test-'))

import { selfSigned } from './remote-cert'
import { remoteHost } from './remote-host'
import { listAddresses } from './remote-state'
import { failure } from './signals'
import { fileWork } from './file-writer'
import { guestStore, hostStore } from './remote-store'
import { remoteGuest } from './remote-guest'
import { cleanCommand, cleanView, refusal } from './remote-rules'
import * as wire from './remote-wire'
import type { Command, View } from './shared'

const until = async (check: () => unknown, ms = 4000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await new Promise((r) => setTimeout(r, 15))
  }
}
const deviceKey = () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey
function setup() {
  const audit: string[] = []
  const ran: Command[] = []
  const left: string[] = []
  const host = remoteHost({
    changed: () => undefined,
    audit: (line) => audit.push(line),
    left: (who) => left.push(who),
    run: async (_run, c, _who, out) => {
      ran.push(c)
      if (c.action === 'attach') {
        out(c.id!, 'screen so far')
      }
      return c.action === 'sample' ? { memory: 1, bytes: new Uint8Array([1, 2, 3]) } : undefined
    }
  })
  const guests: ReturnType<typeof remoteGuest>[] = []
  async function share(more: Partial<Command> = {}) {
    await host.act({ action: 'shareStart', text: '127.0.0.1', ...more }, 'run-1')
    return wire.parseLink(host.state('run-1').link!)
  }
  function guest(link: wire.Peer & { secret?: string }, key = deviceKey(), name = 'Laptop') {
    const seen = { views: [] as View[], term: [] as string[] }
    const { secret, ...peer } = link
    const g = remoteGuest(peer, secret, key, name, {
      view: (v) => seen.views.push(v),
      term: (id, text) => seen.term.push(`${id}:${text}`),
      changed: () => undefined
    })
    guests.push(g)
    return Object.assign(g, { seen, key })
  }
  return { host, audit, ran, left, share, guest, guests }
}
let open: ReturnType<typeof setup> | undefined
const start = () => (open = setup())
afterEach(() => {
  open?.guests.forEach((g) => g.close())
  open?.host.stop()
  vi.restoreAllMocks()
})
const linkOf = async (t: ReturnType<typeof setup>) => {
  await t.host.act({ action: 'shareLink', force: true }, 'run-1')
  return wire.parseLink(t.host.state('run-1').link!)
}
const view = (extra: object = {}) =>
  ({ board: { nodes: [], areas: [], run: 'run-1' }, folder: '/work', ...extra }) as unknown as View

describe('the link and the frames', () => {
  it('keeps the exact link form and refuses anything else', () => {
    const link = {
      host: '192.168.1.20',
      port: 51234,
      share: 'abcDEF123_-x',
      fingerprint: 'f'.repeat(43),
      secret: 's'.repeat(22)
    }
    const text = wire.formatLink(link)
    expect(text).toBe(
      `director://192.168.1.20:51234/abcDEF123_-x#${'f'.repeat(43)}.${'s'.repeat(22)}`
    )
    expect(wire.parseLink(` ${text}\n`)).toEqual(link)
    expect(wire.parseLink(wire.formatLink({ ...link, host: 'fd00::1' })).host).toBe('fd00::1')
    for (const bad of [
      text.replace('director', 'https'),
      text.slice(0, -1),
      text.replace('51234', '70000'),
      text.replace('#', '?'),
      `${text}/../x`
    ]) {
      expect(() => wire.parseLink(bad)).toThrow('not a Director link')
    }
    expect(wire.linkCode(link)).toMatch(/^[A-Z2-9]{3}-[A-Z2-9]{3}$/)
  })
  it('makes a certificate a TLS library reads, signed by its own P-384 key', () => {
    const made = selfSigned()
    const certificate = new X509Certificate(Buffer.from(made.certificate, 'base64'))
    expect(certificate.subject).toBe('CN=Director')
    expect(certificate.verify(createPublicKey(made.key))).toBe(true)
    expect(certificate.publicKey.asymmetricKeyDetails?.namedCurve).toBe('secp384r1')
    expect(wire.fingerprintOf(certificate.raw)).toMatch(/^[\w-]{43}$/)
  })
  it('sends a large message in parts and refuses one over the limit', () => {
    const bytes = new Uint8Array(400000).fill(7)
    const parts = wire.frames({ t: 'cmd', n: 1, c: wire.pack({ action: 'attachment', bytes }) })
    expect(parts.length).toBeGreaterThan(2)
    expect(Math.max(...parts.map((p) => Buffer.byteLength(p)))).toBeLessThan(wire.FRAME)
    const put = wire.assembler()
    let whole: Record<string, unknown> | undefined
    for (const part of parts) {
      whole = put(JSON.parse(part))
    }
    expect((wire.unpack(whole!.c) as Command).bytes).toEqual(bytes)
    const small = wire.assembler(1000)
    expect(() => small(JSON.parse(parts[0]))).toThrow('too large')
    expect(() => wire.assembler()({ i: 3, d: 'AA==' })).toThrow('Invalid')
  })
})
describe('what a guest may send and get', () => {
  it('lets a viewer look and a controller work, and nothing else', () => {
    for (const action of ['history', 'sample', 'limits', 'attach']) {
      expect(refusal(action, 'view')).toBe('')
    }
    for (const action of ['send', 'input', 'manager', 'reload', 'stop', 'attachment']) {
      expect(refusal(action, 'view')).toBe('View only.')
      expect(refusal(action, 'full')).toBe('')
    }
    for (const action of [
      'shareStart',
      'shareAnswer',
      'remoteOpen',
      'settings',
      'accounts',
      'roles',
      'folder',
      'openFolder',
      'web',
      'paste',
      'setup',
      'mode',
      'newTerminal',
      'shell',
      'window',
      'detach',
      'constructor',
      '__proto__'
    ]) {
      expect(refusal(action, 'full')).toBe('Do this at the other computer.')
    }
  })
  it('rebuilds a command from known fields: no tab, no settings, no path for a file', () => {
    const c = cleanCommand({
      action: 'send',
      id: 'n1',
      text: 'hello',
      run: 'another-tab',
      settings: { shell: 'x' },
      roles: { director: 'x' },
      link: 'file:///etc/passwd'
    })
    expect(c).toMatchObject({ action: 'send', id: 'n1', text: 'hello' })
    expect(Object.keys(c)).not.toEqual(expect.arrayContaining(['run', 'settings', 'roles', 'link']))
    const file = cleanCommand({
      action: 'attachment',
      text: '../../../../etc/passwd',
      name: '../../x.sh',
      bytes: new Uint8Array([1])
    })
    expect(file.text).toBe('')
    expect(() => cleanCommand({ action: 'attachment', text: '/etc/passwd' })).toThrow()
    expect(() => cleanCommand({ action: 5 })).toThrow('Invalid')
    expect(() => cleanCommand(null)).toThrow('Invalid')
    expect(cleanCommand({ action: 'send', text: 'x'.repeat(2000000) }).text).toBeUndefined()
  })
  it('sends the board and leaves the settings, other tabs and paths of the app at home', () => {
    const full = view({
      settings: { shell: 'SECRET-SETTING' },
      dataPath: '/home/SECRET-PATH',
      recent: ['/SECRET-RECENT'],
      tabs: [{ id: 'other', folder: '/SECRET-TAB', state: 'Idle' }],
      preference: { agent: 'claude', model: 'SECRET-PREF' },
      roles: { director: 'SECRET-ROLE', manager: '' },
      board: {
        run: 'run-1',
        areas: [],
        nodes: [
          {
            id: 'n1',
            name: 'Director',
            messages: [{ from: 'You', text: 'shown' }],
            computer: { TOKEN: 'SECRET-ENV' },
            nativeCheck: { command: 'SECRET-COMMAND' },
            notes: ['SECRET-NOTE'],
            owed: [{ lines: ['SECRET-OWED'] }],
            since: { 'SECRET-SINCE': 1 },
            waitingSince: { 'SECRET-WAITING': 1 },
            answers: [{ text: 'SECRET-ANSWER', at: 1 }],
            brief: 'SECRET-BRIEF',
            futurePrivate: 'SECRET-FUTURE',
            first: { text: 'SECRET-FIRST' },
            queued: [
              { from: 'Director', text: 'SECRET-QUEUED', at: 1 },
              { from: 'You', text: 'my next message', at: 2 }
            ],
            outgoing: { from: 'Manager', text: 'SECRET-OUTGOING' },
            deferred: { text: 'SECRET-DEFERRED', returning: true, files: [] },
            task: { state: 'open', at: 1, wish: { spec: 'SECRET-WISH', text: 'SECRET-TASK' } },
            transcript: { session: 's', path: '/SECRET-TRANSCRIPT' },
            history: { session: 's', path: '/SECRET-HISTORY', end: 4 }
          }
        ]
      }
    })
    const text = JSON.stringify(cleanView(full))
    expect(text).not.toContain('SECRET')
    expect(text).toContain('shown')
    expect(text).toContain('my next message')
    expect(cleanView(full).board.nodes[0].history).toEqual({ session: 's', end: 4, path: '' })
  })
})
describe('what is kept on disk', () => {
  it('keeps the host certificate, this device key and the remote tabs, for the owner only', async () => {
    const host = hostStore()
    expect(hostStore().certificate).toBe(host.certificate)
    const guest = guestStore()
    expect(guest.tabs()).toEqual([])
    const key = wire.publicText(guest.key())
    const tab = {
      id: 'remote-1',
      name: 'Studio PC',
      peer: { host: '192.168.1.20', port: 5000, share: 'a'.repeat(12), fingerprint: 'f'.repeat(43) }
    }
    await guest.keep([tab])
    const again = guestStore()
    expect(again.tabs()).toEqual([tab])
    expect(wire.publicText(again.key())).toBe(key)
    for (const name of ['remote-host.json', 'remote-guest.json']) {
      expect(statSync(join(dir.root, name)).mode & 0o777).toBe(0o600)
    }
    // The link's secret is never among what a guest keeps.
    expect(readFileSync(join(dir.root, 'remote-guest.json'), 'utf8')).not.toContain('secret')
  })
})
describe('on a Windows computer', () => {
  it('offers the real IPv4 addresses out of a Windows list of network cards', () => {
    // The shapes Windows reports: WSL and Hyper-V switches, a VPN, IPv6 with and without a scope,
    // a card that is down (no entries), one with only a link local address, and the loopback.
    const v6 = {
      family: 'IPv6',
      netmask: 'ffff:ffff:ffff:ffff::',
      mac: '00:15:5d:00:00:01',
      internal: false
    }
    const v4 = { family: 'IPv4', mac: '00:15:5d:00:00:01', internal: false }
    const cards = {
      'vEthernet (WSL (Hyper-V firewall))': [
        {
          ...v6,
          address: 'fe80::1c2b:3d4e:5f60:7182%29',
          scopeid: 29,
          cidr: 'fe80::1c2b:3d4e:5f60:7182/64'
        },
        { ...v4, address: '172.19.112.1', netmask: '255.255.240.0', cidr: '172.19.112.1/20' }
      ],
      'vEthernet (Default Switch)': [
        { ...v4, address: '172.28.0.1', netmask: '255.255.240.0', cidr: '172.28.0.1/20' }
      ],
      'Wi-Fi': [
        { ...v6, address: '2001:db8::1234', scopeid: 0, cidr: '2001:db8::1234/64' },
        { ...v6, address: 'fe80::aaaa:bbbb:cccc:dddd%12', scopeid: 12, cidr: null },
        { ...v4, address: '192.168.1.20', netmask: '255.255.255.0', cidr: '192.168.1.20/24' }
      ],
      Tailscale: [{ ...v4, address: '100.101.102.103', netmask: '255.255.255.255', cidr: null }],
      'Ethernet 2': [],
      'Bluetooth Network Connection': [
        { ...v4, address: '169.254.44.7', netmask: '255.255.0.0', cidr: '169.254.44.7/16' }
      ],
      'Local Area Connection* 1': undefined,
      'Old system': [{ family: 4, address: '10.0.0.5', internal: false }],
      Broken: [null, { family: 'IPv4' }, { family: 'IPv4', address: 5, internal: false }, 'x'],
      'Twice (bridge)': [
        { ...v4, address: '192.168.1.20' },
        { ...v4, address: '0.0.0.0' }
      ],
      'Loopback Pseudo-Interface 1': [
        { family: 'IPv6', address: '::1', internal: true, scopeid: 0 },
        { family: 'IPv4', address: '127.0.0.1', internal: true }
      ]
    }
    expect(listAddresses(cards)).toEqual([
      { address: '192.168.1.20', label: '192.168.1.20 (Wi-Fi)' },
      { address: '100.101.102.103', label: '100.101.102.103 (Tailscale)' },
      { address: '10.0.0.5', label: '10.0.0.5 (Old system)' },
      { address: '172.19.112.1', label: '172.19.112.1 (vEthernet (WSL (Hyper-V firewall)))' },
      { address: '172.28.0.1', label: '172.28.0.1 (vEthernet (Default Switch))' },
      { address: '127.0.0.1', label: '127.0.0.1 (this computer only)' }
    ])
    for (const none of [undefined, null, {}, [], 'x', 7]) {
      expect(listAddresses(none)).toEqual([
        { address: '127.0.0.1', label: '127.0.0.1 (this computer only)' }
      ])
    }
  })
  it('makes and reads its keys under a data folder with spaces, and shares from there', async () => {
    const before = dir.root
    dir.root = join(mkdtempSync(join(tmpdir(), 'Local App Data ')), 'Director Dev', 'data')
    mkdirSync(join(dir.root, 'director-check=0123456789abcdef'), { recursive: true })
    dir.root = join(dir.root, 'director-check=0123456789abcdef')
    try {
      const made = hostStore()
      expect(existsSync(join(dir.root, 'remote-host.json'))).toBe(true)
      expect(hostStore().key).toBe(made.key)
      expect(wire.publicText(guestStore().key())).toBe(wire.publicText(guestStore().key()))
      const t = start()
      const g = t.guest(await t.share({ force: true }))
      await until(() => g.info.state === 'live')
      expect(wire.fingerprintOf(Buffer.from(hostStore().certificate, 'base64'))).toBe(
        wire.parseLink(wire.formatLink({ ...(await linkOf(t)), secret: 's'.repeat(22) }))
          .fingerprint
      )
    } finally {
      open?.guests.forEach((g) => g.close())
      open?.host.stop()
      open = undefined
      dir.root = before
    }
  })
  it('says plainly when sharing cannot start and writes the real error down', async () => {
    const before = dir.root
    dir.root = join(before, 'missing', 'folder')
    try {
      const t = start()
      await expect(t.share()).rejects.toThrow(
        'Sharing could not start: this computer could not save its key.'
      )
      expect(t.audit.join('\n')).toMatch(/remote: the key could not be made or read: Error: ENOENT/)
      expect(t.host.state('run-1')).toMatchObject({ on: false, port: 0 })
    } finally {
      dir.root = before
    }
    const failed = Object.assign(
      new Error('listen EADDRNOTAVAIL: address not available\nsecond line'),
      {
        code: 'EADDRNOTAVAIL'
      }
    )
    failure('shareStart\nforged', failed)
    failure('view', 'a plain text')
    await fileWork(join(dir.root, 'signals.log'), async () => {})
    const lines = readFileSync(join(dir.root, 'signals.log'), 'utf8').trim().split('\n').slice(-2)
    expect(lines[0]).toMatch(
      /^\S+ command shareStart\?forged failed: Error EADDRNOTAVAIL: listen EADDRNOTAVAIL: address not available second line \| at .+remote\.test\.ts/
    )
    expect(lines[1]).toMatch(/ command view failed: Error: a plain text \| at /)
  })
})
describe('host and guest over TLS', () => {
  it('pairs with a link, shows the view, runs commands and writes the audit lines', async () => {
    const t = start()
    const link = await t.share({ force: true })
    t.host.publish('run-1', () => view({ folder: '/first' }))
    const g = t.guest(link)
    await until(() => g.info.state === 'live')
    expect(g.info).toMatchObject({ rights: 'full', reached: true })
    await until(() => g.seen.views.length)
    expect(g.seen.views[0].folder).toBe('/first')
    await new Promise((r) => setTimeout(r, 170))
    t.host.publish('run-1', () => view({ folder: '/second' }))
    await until(() => g.seen.views.at(-1)?.folder === '/second')
    await g.send({ action: 'send', id: 'n1', text: 'hello', run: 'other' } as Command)
    expect(t.ran.at(-1)).toMatchObject({ action: 'send', id: 'n1', text: 'hello' })
    expect(t.ran.at(-1)).not.toHaveProperty('run')
    expect(await g.send({ action: 'sample' })).toEqual({
      memory: 1,
      bytes: new Uint8Array([1, 2, 3])
    })
    await g.send({ action: 'attach', id: 'screen-1' })
    expect(g.seen.term).toEqual(['screen-1:screen so far'])
    const big = new Uint8Array(600000).fill(9)
    await g.send({ action: 'attachment', id: 'screen-1', bytes: big, name: 'a.png' })
    expect(t.ran.at(-1)?.bytes?.length).toBe(600000)
    await expect(g.send({ action: 'settings' })).rejects.toThrow('Do this at the other computer.')
    await expect(g.send({ action: 'shareStart', text: '0.0.0.0' })).rejects.toThrow()
    expect(t.ran.some((c) => c.action === 'settings' || c.action.startsWith('share'))).toBe(false)
    expect(t.host.state('run-1')).toMatchObject({ used: true, link: undefined })
    expect(t.host.state('run-1').devices).toMatchObject([{ name: 'Laptop', connected: true }])
    const log = t.audit.join('\n')
    expect(log).toMatch(/remote: sharing started on 127\.0\.0\.1:\d+, full/)
    expect(log).toMatch(/remote: Laptop \([\w-]{16}\) connected from [\d.:a-f]+, full/)
    expect(log).toContain('sent "send"')
    expect(log).toContain('refused "settings"')
    expect(log.match(/sent "send"/g)).toHaveLength(1)
  })
  it('refuses a used link, an expired link and a wrong version', async () => {
    const t = start()
    const link = await t.share({ force: true })
    const first = t.guest(link)
    await until(() => first.info.state === 'live')
    const second = t.guest(link)
    await until(() => second.info.state === 'ended')
    expect(second.info.reason).toContain('already used')
    await t.host.act({ action: 'shareLink', force: true }, 'run-1')
    const fresh = wire.parseLink(t.host.state('run-1').link!)
    const later = Date.now() + wire.LINK_LIFE + 1000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    expect(t.host.state('run-1').link).toBeUndefined()
    const late = t.guest(fresh)
    await until(() => late.info.state === 'ended')
    expect(late.info.reason).toContain('expired')
    expect(t.audit.join('\n')).not.toContain('wrong')
  })
  it('closes the share after five wrong secrets', async () => {
    const t = start()
    const link = await t.share()
    const good = t.guest({ ...link }, deviceKey())
    await until(() => good.info.state === 'waiting')
    for (let i = 1; i <= 5; i++) {
      const g = t.guest({ ...link, secret: wire.b64(Buffer.alloc(16, i)) })
      await until(() => g.info.state === 'ended')
      expect(g.info.reason).toBe(i < 5 ? 'This link is not valid.' : g.info.reason)
    }
    await until(() => !t.host.state('run-1').on)
    expect(t.host.state('run-1').notice).toContain('5 wrong tries')
    await until(() => good.info.state === 'ended')
    expect(t.audit.filter((l) => l.includes('wrong secret')).length).toBe(5)
    const after = t.guest({ ...link })
    await until(() => after.info.state === 'lost')
  })
  it('does not talk to a computer with another certificate', async () => {
    const t = start()
    const link = await t.share({ force: true })
    const g = t.guest({ ...link, fingerprint: wire.b64(Buffer.alloc(32, 1)) })
    await until(() => g.info.state === 'ended')
    expect(g.info.reason).toContain('not the computer the link was made on')
    expect(t.audit.join('\n')).not.toContain('connected')
    expect(t.host.state('run-1').used).toBe(false)
  })
  it('asks at the host: deny, allow once, always allow', async () => {
    const t = start()
    const link = await t.share()
    const denied = t.guest(link, deviceKey(), 'Tablet <script>')
    await until(() => t.host.state('run-1').asking)
    const asking = t.host.state('run-1').asking!
    expect(asking).toMatchObject({
      name: 'Tablet script',
      rights: 'full',
      code: wire.linkCode(link)
    })
    await until(() => denied.info.state === 'waiting')
    expect(denied.info.code).toBe(asking.code)
    await t.host.act({ action: 'shareAnswer', id: asking.device, text: 'deny' }, 'run-1')
    await until(() => denied.info.state === 'ended')
    expect(denied.info.reason).toBe('Refused on the other computer.')

    await t.host.act({ action: 'shareLink' }, 'run-1')
    const once = t.guest(wire.parseLink(t.host.state('run-1').link!))
    await until(() => t.host.state('run-1').asking)
    await t.host.act(
      { action: 'shareAnswer', id: t.host.state('run-1').asking!.device, text: 'once' },
      'run-1'
    )
    await until(() => once.info.state === 'live')
    expect(t.host.state('run-1').devices).toMatchObject([
      { always: false, stays: false, connected: true }
    ])
    // Once is one connection: after a break the same device needs a new link.
    t.host.cut()
    await until(() => once.info.state === 'ended', 6000)
    expect(once.info.reason).toBe('This device was allowed once. Ask for a new link.')

    await t.host.act({ action: 'shareLink' }, 'run-1')
    const always = t.guest(wire.parseLink(t.host.state('run-1').link!), deviceKey(), 'Desk')
    await until(() => t.host.state('run-1').asking)
    const id = t.host.state('run-1').asking!.device
    await t.host.act({ action: 'shareAnswer', id, text: 'always' }, 'run-1')
    await until(() => always.info.state === 'live')
    expect(t.host.state('run-1').devices.find((d) => d.id === id)).toMatchObject({ always: true })
    // Always allowed: the same device comes back with its key alone, no link and no click.
    const back = t.guest({ ...link, secret: undefined }, always.key, 'Desk')
    await until(() => back.info.state === 'live')
    // Another device with no link is not let in, and its try is not a wrong secret.
    const stranger = t.guest({ ...link, secret: undefined })
    await until(() => stranger.info.state === 'ended')
    expect(stranger.info.reason).toBe('This device is not allowed. Ask for a new link.')
    await t.host.act({ action: 'shareRemove', id }, 'run-1')
    await until(() => always.info.state === 'ended' && back.info.state === 'ended')
    const again = t.guest({ ...link, secret: undefined }, always.key, 'Desk')
    await until(() => again.info.state === 'ended')
  })
  it('spares an always allowed device the click only for the same Director and rights, never the link', async () => {
    const t = start()
    const key = deviceKey()
    const asked = async (run = 'run-1') => {
      await until(() => t.host.state(run).asking)
      return t.host.state(run).asking!.device
    }
    const first = t.guest(await t.share({ name: 'view' }), key, 'Desk')
    await t.host.act({ action: 'shareAnswer', id: await asked(), text: 'always' }, 'run-1')
    await until(() => first.info.state === 'live')
    await t.host.act({ action: 'shareStop' }, 'run-1')
    // The same Director is shared again, view only: its key alone does not open the new share,
    const again = await t.share({ name: 'view' })
    const bare = t.guest({ ...again, secret: undefined }, key, 'Desk')
    await until(() => bare.info.state === 'ended')
    expect(bare.info.reason).toBe('This device is not allowed. Ask for a new link.')
    // with the new link it gets in and nobody is asked.
    const second = t.guest(again, key, 'Desk')
    await until(() => second.info.state === 'live')
    expect(t.host.state('run-1').asking).toBeUndefined()
    expect(t.host.state('run-1').devices).toMatchObject([{ name: 'Desk', always: true }])
    await t.host.act({ action: 'shareStop' }, 'run-1')
    // Allowed to view, it is asked about again when the same Director is shared with full control,
    const full = t.guest(await t.share(), key, 'Desk')
    expect(await asked()).toBe(t.host.state('run-1').asking!.device)
    expect(full.info.state).not.toBe('live')
    await t.host.act({ action: 'shareAnswer', id: await asked(), text: 'deny' }, 'run-1')
    // and when another Director is shared.
    await t.host.act({ action: 'shareStart', text: '127.0.0.1', name: 'view' }, 'run-2')
    const other = t.guest(wire.parseLink(t.host.state('run-2').link!), key, 'Desk')
    await asked('run-2')
    expect(other.info.state).not.toBe('live')
    expect(t.host.state('run-2').devices).toEqual([])
  })
  it('keeps a viewer from sending, follows the rights switch, and stops for everyone', async () => {
    const t = start()
    const link = await t.share({ force: true, name: 'view' })
    const g = t.guest(link)
    await until(() => g.info.state === 'live')
    expect(g.info.rights).toBe('view')
    await expect(g.send({ action: 'send', id: 'n1', text: 'x' })).rejects.toThrow('View only.')
    await expect(g.send({ action: 'input', id: 's', text: 'ls\r' })).rejects.toThrow('View only.')
    await g.send({ action: 'history', id: 'n1' })
    expect(t.ran.map((c) => c.action)).toEqual(['history'])
    await t.host.act({ action: 'shareRights', text: 'full' }, 'run-1')
    await until(() => g.info.rights === 'full')
    await g.send({ action: 'send', id: 'n1', text: 'now' })
    await t.host.act({ action: 'shareStop' }, 'run-1')
    await until(() => g.info.state === 'ended')
    expect(g.info.reason).toContain('Sharing was stopped')
    expect(t.host.state('run-1').on).toBe(false)
    expect(t.left.length).toBe(1)
    await expect(g.send({ action: 'send', id: 'n1', text: 'x' })).rejects.toThrow()
  })
  it('comes back after a dropped connection without a new link', async () => {
    const t = start()
    const link = await t.share({ force: true })
    const g = t.guest(link)
    await until(() => g.info.state === 'live')
    t.host.publish('run-1', () => view({ folder: '/kept' }))
    // The host cuts the socket, as a network break would.
    t.host.cut()
    await until(() => g.info.state === 'lost')
    await until(() => g.info.state === 'live', 6000)
    await until(() => g.seen.views.at(-1)?.folder === '/kept')
    await g.send({ action: 'send', id: 'n1', text: 'after' })
    expect(t.ran.at(-1)?.text).toBe('after')
  })
})
