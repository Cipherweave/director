import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:https'
import { WebSocket } from 'ws'
import { hello } from './phone/keys'

// A phone against the real host over TLS, with the code that runs on the phone's page.
const dir = vi.hoisted(() => ({ root: '' }))
vi.mock('./runtime', () => ({
  get root() {
    return dir.root
  }
}))
dir.root = mkdtempSync(join(tmpdir(), 'remote-phone-'))

import { remoteHost } from './remote-host'
import { admit, moment, newConn, type Share } from './remote-admit'
import { phoneDoor } from './remote-phone'
import { cleanCommand } from './remote-rules'
import { notSent } from './queue'
import { phoneView, type PhoneView } from './phone-view'
import { newKey, readAddress } from './phone/keys'
import { phoneLine, type LineState } from './phone/line'
import type { Command, View } from './shared'

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (check: () => unknown, ms = 6000) => {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) {
      throw new Error('timed out')
    }
    await pause(15)
  }
}
const agent = (id: string, more: object = {}) => ({
  id,
  parent: null,
  name: id,
  agent: 'claude',
  model: '',
  line: '',
  state: 'Idle',
  start: 1,
  depth: 0,
  messages: [],
  ...more
})
const view = (nodes: object[], areas: object[] = []) =>
  ({ board: { nodes, areas, run: 'run-1' }, folder: '/private/work' }) as unknown as View
const board = view(
  [
    agent('Lead', { messages: [{ from: 'You', typed: true, text: 'first words' }] }),
    agent('Web', { parent: 'Lead', messages: [{ from: 'Web', text: 'secret of Web' }] })
  ],
  [{ id: 'a', name: 'Web site', checks: [{ id: 'c', text: 'Fix it', state: 'open', revision: 1 }] }]
)
let host: ReturnType<typeof remoteHost>
const audit: string[] = []
const ran: Command[] = []
const phones: ReturnType<typeof phoneLine>[] = []
async function share(more: Partial<Command> = {}, phone = true) {
  audit.length = ran.length = 0
  host = remoteHost({
    changed: () => undefined,
    audit: (line) => audit.push(line),
    left: () => undefined,
    run: async (_run, c) => {
      const no = notSent(c.text ?? '', undefined, c.phone)
      if (no) {
        throw new Error(no)
      }
      ran.push(c)
    }
  })
  await host.act({ action: 'shareStart', text: '127.0.0.1', ...more }, 'run-1')
  if (phone) {
    await host.act({ action: 'sharePhone', text: 'on' }, 'run-1')
  }
  host.publish('run-1', () => board)
  return host.state('run-1').phoneLink ?? ''
}
const typeCode = (text: string) =>
  host.act({ action: 'shareCode', id: host.state('run-1').asking!.device, text }, 'run-1')
async function phone(link: string, key?: CryptoKeyPair) {
  vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0')
  const url = new URL(link)
  const own = key ?? (await newKey())
  const seen = { states: [] as LineState[], views: [] as PhoneView[], spent: 0, key: own }
  const peer = readAddress(url.pathname, url.hash)!
  const line = phoneLine(`${url.origin}${url.pathname}`, peer, own, 'iPhone', {
    changed: (s) => seen.states.push(s),
    view: (v) => seen.views.push(v),
    spent: () => seen.spent++
  })
  phones.push(line)
  return Object.assign(seen, { line, now: () => seen.states.at(-1) })
}
function ask(link: string, path: string, method = 'GET', headers = {}, body = '') {
  const { port } = new URL(link)
  const to = { host: '127.0.0.1', port, path, method, headers, rejectUnauthorized: false }
  return new Promise<number>((done) => {
    const req = request(to, (res) => {
      done(res.statusCode ?? 0)
      res.destroy()
    })
    req.on('error', () => done(0))
    req.end(body)
  })
}
afterEach(() => {
  phones.splice(0).forEach((p) => p.close())
  host?.stop()
  vi.unstubAllEnvs()
})

describe('a phone', () => {
  it('pairs by its link and the click, sees team, list and one chat, and writes to it', async () => {
    const p = await phone(await share())
    await until(() => host.state('run-1').asking)
    const asking = host.state('run-1').asking!
    expect(asking).toMatchObject({ name: 'iPhone', phone: true })
    await until(() => p.now()?.state === 'waiting')
    // The phone shows a code; the person types it at the computer.
    expect(asking).not.toHaveProperty('code')
    await typeCode(p.now()!.code!)
    expect(p.views).toEqual([])
    await host.act(
      { action: 'shareAnswer', id: asking.device, text: 'while', write: true },
      'run-1'
    )
    await until(() => p.views.length)
    expect(p.spent).toBeGreaterThan(0)
    expect(p.views[0].team.map((n) => [n.name, n.depth])).toEqual([
      ['Lead', 0],
      ['Web', 1]
    ])
    expect(p.views[0].list[0].items).toMatchObject([{ text: 'Fix it', mark: 'open' }])
    // Only the chat it has open is sent, and never the paths of the computer.
    expect(JSON.stringify(p.views)).not.toMatch(/first words|secret of Web|private/)
    p.line.open('Lead')
    await until(() => p.views.at(-1)?.chat)
    expect(p.views.at(-1)?.chat?.messages).toMatchObject([{ you: true, text: 'first words' }])
    await p.line.send('Lead', 'hello')
    expect(ran).toMatchObject([{ action: 'send', id: 'Lead', text: 'hello' }])

    host.cut()
    await until(() => p.now()?.state === 'lost')
    await expect(p.line.send('Lead', 'x')).rejects.toThrow('Not connected')
    await until(() => p.now()?.state === 'live')
    await until(() => p.views.at(-1)?.chat)
    await p.line.send('Lead', 'back')
    expect(ran.at(-1)).toMatchObject({ text: 'back' })
    // Nothing of a phone is remembered after the share.
    expect(host.state('run-1').trust.devices).toEqual([])

    await host.act({ action: 'shareStop' }, 'run-1')
    await until(() => p.now()?.state === 'ended')
    expect(await ask(`https://127.0.0.1:${new URL(await share()).port}`, '/')).toBe(404)
  })
  it('tells its person why a line with / or ! was not sent', async () => {
    const p = await phone(await share({ force: true, write: true }))
    await until(() => p.now()?.state === 'live')
    for (const text of ['/clear', '!ls']) {
      await expect(p.line.send('Lead', text)).rejects.toThrow(
        'A message that starts with / or ! can only be sent at the computer.'
      )
    }
    expect(ran).toEqual([])
  })
  it('is kept out: refused, allowed once, a used link, another key, a viewer', async () => {
    const link = await share()
    const first = await phone(link)
    await until(() => host.state('run-1').asking)
    const { device } = host.state('run-1').asking!
    await host.act({ action: 'shareAnswer', id: device, text: 'deny' }, 'run-1')
    await until(() => first.now()?.state === 'ended')
    expect(first.now()?.reason).toBe('Refused on the other computer.')
    const again = await phone(link)
    await until(() => again.now()?.state === 'ended')
    expect(again.now()?.reason).toContain('already used')
    expect([...first.views, ...again.views, ...ran]).toEqual([])

    await host.act({ action: 'shareLink' }, 'run-1')
    const once = await phone(host.state('run-1').phoneLink!)
    await until(() => host.state('run-1').asking)
    const asked = host.state('run-1').asking!.device
    await until(() => once.now()?.code)
    await typeCode(once.now()!.code!)
    await host.act({ action: 'shareAnswer', id: asked, text: 'once' }, 'run-1')
    await until(() => once.now()?.state === 'live')
    await host.act({ action: 'shareRights', text: 'view' }, 'run-1')
    await until(() => once.now()?.rights === 'view')
    await expect(once.line.send('Lead', 'x')).rejects.toThrow()
    host.cut()
    await until(() => once.now()?.state === 'ended')
    expect(once.now()?.reason).toContain('allowed once')
    expect(ran).toEqual([])
  })
  it('that may write asks again after an hour without input, a view only one stays', async () => {
    const link = await share()
    for (const write of [false, true]) {
      await host.act({ action: 'shareLink' }, 'run-1')
      const p = await phone(host.state('run-1').phoneLink!)
      await until(() => host.state('run-1').asking && p.now()?.code)
      const id = host.state('run-1').asking!.device
      await typeCode(p.now()!.code!)
      await host.act({ action: 'shareAnswer', id, text: 'while', write }, 'run-1')
      await until(() => p.now()?.state === 'live')
      const now = Date.now()
      let ahead = 3000000
      vi.spyOn(Date, 'now').mockImplementation(() => now + ahead)
      await p.line.send('Lead', 'here').catch(() => undefined)
      ahead += 3000000
      // Coming back by itself is no input.
      host.cut()
      await until(() => p.now()?.state === 'lost')
      p.line.wake()
      await until(() => p.now()?.state === 'live')
      await new Promise((r) => setTimeout(r, 5200))
      await until(() => p.now()?.state === 'live')
      expect(host.state('run-1').asking).toBeUndefined()
      ahead += 900000
      if (!write) {
        await new Promise((r) => setTimeout(r, 5200))
        // (The clock jumped, so its line broke; it came back by itself.)
        await until(() => p.now()?.state === 'live')
        expect(p.now()).toMatchObject({ rights: 'view' })
        expect(host.state('run-1').asking).toBeUndefined()
        vi.restoreAllMocks()
        p.line.close()
        continue
      }
      await until(() => host.state('run-1').asking && p.now()?.state === 'waiting', 12000)
      expect(host.state('run-1').asking).toMatchObject({ phone: true, again: true, device: id })
      await expect(
        host.act({ action: 'shareAnswer', id, text: 'while', write }, 'run-1')
      ).rejects.toThrow('Type the code')
      await typeCode(p.now()!.code!)
      await host.act({ action: 'shareAnswer', id, text: 'while', write }, 'run-1')
      await until(() => p.now()?.state === 'live')
      await p.line.send('Lead', 'again')
      ahead += 4000000
      // Denied: from then on it needs a new link.
      await until(() => host.state('run-1').asking, 12000)
      await host.act({ action: 'shareAnswer', id, text: 'deny' }, 'run-1')
      await until(() => p.now()?.state === 'ended')
      vi.restoreAllMocks()
      const back = await phone(link.replace(/\.[\w-]+$/, ''), p.key)
      await until(() => back.now()?.state === 'ended')
      expect(back.now()?.reason).toContain('Ask for a new link')
    }
  }, 60000)
  it('asked again shows the right code also with a new link, and three wrong ones end that', async () => {
    await share()
    const letIn = async () => {
      const p = await phone(host.state('run-1').phoneLink!)
      await until(() => host.state('run-1').asking && p.now()?.code)
      await typeCode(p.now()!.code!)
      const { device: id, right } = host.state('run-1').asking!
      expect(right).toBe(true)
      await host.act({ action: 'shareAnswer', id, text: 'while', write: true }, 'run-1')
      await until(() => p.now()?.state === 'live')
      p.line.close()
      return p.key
    }
    const key = await letIn()
    const now = Date.now()
    vi.spyOn(Date, 'now').mockImplementation(() => now + 4000000)
    await host.act({ action: 'shareLink' }, 'run-1')
    const link = host.state('run-1').phoneLink!
    const p = await phone(link, key)
    await until(() => host.state('run-1').asking?.again && p.now()?.code)
    for (const text of ['AAA-AAA', 'BBB-BBB']) {
      await typeCode(text)
    }
    await typeCode(p.now()!.code!)
    expect(host.state('run-1').asking).toMatchObject({ right: true, wrong: 2 })
    p.line.close()
    await until(() => !host.state('run-1').asking)
    const next = await phone(link, key)
    await until(() => host.state('run-1').asking?.again && next.now()?.code)
    for (let i = 0; i < 3; i++) {
      await typeCode('AAA-AAA')
    }
    await until(() => next.now()?.state === 'ended')
    const back = await phone(link.replace(/\.[\w-]+$/, ''), key)
    await until(() => back.now()?.state === 'ended')
    expect(back.now()?.reason).toContain('Ask for a new link')
    vi.restoreAllMocks()
  }, 30000)
  it('does not let a phone approval grant computer access or survive switching phones off', async () => {
    const link = await share()
    const p = await phone(link)
    await until(() => host.state('run-1').asking && p.now()?.code)
    await typeCode(p.now()!.code!)
    await host.act(
      { action: 'shareAnswer', id: host.state('run-1').asking!.device, text: 'while', write: true },
      'run-1'
    )
    await until(() => p.now()?.state === 'live')
    const url = new URL(link)
    const peer = readAddress(url.pathname, url.hash)!
    delete peer.secret
    const socket = new WebSocket(`${url.origin.replace('https:', 'wss:')}${url.pathname}`, {
      rejectUnauthorized: false
    })
    const messages: { t: string }[] = []
    socket.on('message', async (data) => {
      const m = JSON.parse(data.toString())
      messages.push(m)
      if (m.t === 'nonce') {
        socket.send(JSON.stringify(await hello(p.key, peer, m.nonce, 'Phone')))
      }
    })
    try {
      await until(() => messages.some((m) => m.t === 'welcome' || m.t === 'refused'))
      expect(messages.map((m) => m.t)).not.toContain('welcome')
    } finally {
      socket.terminate()
    }
    await host.act({ action: 'sharePhone', text: 'off' }, 'run-1')
    await until(() => p.now()?.state === 'ended')
    await host.act({ action: 'sharePhone', text: 'on' }, 'run-1')
    const again = await phone(`${url.origin}${url.pathname}#${peer.fingerprint}`, p.key)
    await until(() => again.now()?.state === 'ended' || again.now()?.state === 'live')
    expect(again.now()?.state).toBe('ended')
  })
  it('revokes phone reconnection approval when phones are switched off', async () => {
    const link = await share({ force: true, write: true })
    const p = await phone(link)
    await until(() => p.now()?.state === 'live')
    await host.act({ action: 'sharePhone', text: 'off' }, 'run-1')
    await until(() => p.now()?.state === 'ended')
    await host.act({ action: 'sharePhone', text: 'on' }, 'run-1')
    const url = new URL(link)
    const again = await phone(
      `${url.origin}${url.pathname}#${readAddress(url.pathname, url.hash)!.fingerprint}`,
      p.key
    )
    await until(() => again.now()?.state === 'live' || again.now()?.state === 'ended')
    expect(again.now()?.state).toBe('ended')
  })
  it('cancels a pending phone approval immediately when phones are switched off', async () => {
    const p = await phone(await share())
    await until(() => host.state('run-1').asking)
    const { device } = host.state('run-1').asking!
    await host.act({ action: 'sharePhone', text: 'off' }, 'run-1')
    expect(host.state('run-1').asking).toBeUndefined()
    await host.act({ action: 'shareAnswer', id: device, text: 'while', write: true }, 'run-1')
    await until(() => p.now()?.state === 'ended')
  })
  it('refuses a malformed secret without throwing out of the request handler', async () => {
    const peer = { share: 'a'.repeat(12), fingerprint: 'f'.repeat(43), secret: 's'.repeat(22) }
    const c = newConn({} as never, '127.0.0.1', true)
    const made: Share = {
      run: 'r',
      id: peer.share,
      rights: 'full',
      phones: new Map(),
      tickets: new Map(),
      once: new Set(),
      strikes: 0,
      conns: new Set(),
      link: {
        secret: peer.secret,
        used: false,
        confirm: true,
        write: false,
        made: moment()
      }
    }
    const strike = vi.fn()
    const message = await hello(await newKey(), peer, c.nonce, 'Phone')
    message.secret = 'é'.repeat(22)
    expect(() =>
      admit(made, c, message, {
        fingerprint: peer.fingerprint,
        trust: { find: () => undefined, trust: vi.fn(), needPassword: vi.fn() },
        ask: vi.fn(),
        strike,
        welcome: vi.fn(),
        drop: vi.fn(),
        send: vi.fn(),
        changed: vi.fn()
      })
    ).not.toThrow()
    expect(strike).toHaveBeenCalledOnce()
  })
  it('gets nothing until phones are let in, and only its own page may speak', async () => {
    const link = await share({ force: true, write: true }, false)
    expect(link).toBe('')
    const direct = host.state('run-1').link!.replace('director:', 'https:')
    const path = new URL(direct).pathname
    const own = { 'x-director': 'phone' }
    expect(await ask(direct, path)).toBe(404)
    expect(await ask(direct, `${path}/line`, 'GET', own)).toBe(404)
    await host.act({ action: 'sharePhone', text: 'on' }, 'run-1')
    expect(await ask(direct, `${path}/line`)).toBe(404)
    const foreign = { ...own, origin: 'https://evil.example' }
    expect(await ask(direct, `${path}/line`, 'GET', foreign)).toBe(404)
    expect(await ask(direct, '/aaaaaaaaaaaa/line', 'GET', own)).toBe(404)
    expect(await ask(direct, `${path}/line/${'a'.repeat(32)}`, 'POST', own, '{}')).toBe(404)
    expect(await ask(direct, `${path}/line`, 'GET', own)).toBe(200)

    const p = await phone(direct)
    await until(() => p.now()?.state === 'live')
    await host.act({ action: 'sharePhone', text: 'off' }, 'run-1')
    await until(() => p.now()?.state === 'ended')
    expect(await ask(direct, path)).toBe(404)
    await host.act({ action: 'shareStop' }, 'run-1')
    expect(await ask(direct, path)).toBe(0)
  })
  it('may ask for nothing but to send, and is cut when it says too much', async () => {
    const { refusal } = await import('./remote-rules')
    for (const action of ['input', 'attach', 'size', 'stop', 'history', 'attachment', 'settings']) {
      expect(refusal(action, 'full', true)).not.toBe('')
    }
    expect([refusal('send', 'full', true), refusal('send', 'view', true)]).toEqual([
      '',
      'View only: you can look here, not write.'
    ])
    const p = await phone(await share({ force: true, write: true }))
    await until(() => p.now()?.state === 'live')
    await expect(p.line.send('Lead', 'x'.repeat(300000))).rejects.toThrow('Connection lost')
    expect(ran).toEqual([])
  })
  it('allows text only from a phone, never file writes hidden inside send', () => {
    expect(() =>
      cleanCommand(
        {
          action: 'send',
          id: 'Lead',
          text: 'hello',
          files: [{ name: 'file.txt', type: 'text/plain', bytes: new Uint8Array([1]) }]
        },
        true
      )
    ).toThrow('text only')
    expect(
      cleanCommand(
        { action: 'send', id: 'Lead', text: 'hello', agent: 'codex', model: 'other', force: true },
        true
      )
    ).toEqual({ action: 'send', id: 'Lead', text: 'hello', phone: true })
  })
  it('gets a page whose one script cannot be ended or added to', () => {
    const folder = join(dir.root, 'page/phone')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'phone.js'), 'let a="</script><script>bad()"')
    writeFileSync(join(folder, 'phone.css'), '')
    let html = ''
    let head: Record<string, string> = {}
    const door = phoneDoor({
      find: () => ({}),
      full: () => false,
      connect: () => undefined,
      audit: (line) => audit.push(line),
      folder
    })
    const res = {
      writeHead: (_code: number, h: Record<string, string>) => (head = h),
      end: (text: string) => (html = text)
    }
    expect(door({ url: '/aaaaaaaaaaaa', method: 'GET' } as never, res as never)).toBe(true)
    expect(html.match(/<\/script>/g)).toHaveLength(1)
    expect(head['content-security-policy']).toMatch(/default-src 'none'; script-src 'sha256-/)
  })
  it('leaves out finished agents and steps, and shows words that still wait', () => {
    const lead = agent('Lead', {
      messages: [
        { from: 'Lead', text: 'ran a command', tool: true },
        { from: 'Lead', text: 'answer' }
      ],
      queued: [
        { from: 'You', text: 'next', at: 1 },
        { from: 'Director', text: 'PRIVATE-WAITING', at: 2 }
      ],
      waitingSince: { 'PRIVATE-SINCE': 1 },
      brief: 'PRIVATE-BRIEF',
      owed: [{ lines: ['PRIVATE-OWED'] }] as never
    })
    const seen = phoneView(view([lead, agent('Old', { archived: true })]), 'Lead')
    expect(seen.team.map((n) => n.id)).toEqual(['Lead'])
    expect(JSON.stringify(seen)).not.toContain('PRIVATE')
    expect(seen.chat?.messages.map((m) => [m.text, !!m.waits])).toEqual([
      ['answer', false],
      ['next', true]
    ])
  })
})
