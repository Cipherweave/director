import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createPrivateKey, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { connect, type AddressInfo, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import * as tls from 'node:tls'
import { relayServer } from '../../cloud/apps/director-relay/src/node'
import { publicText } from './remote-wire'

// The usual certificates are read once: every test gets a fresh copy of the way.
let line: typeof import('./relay-line')
beforeEach(async () => {
  vi.resetModules()
  line = await import('./relay-line')
})
const closing: (() => void)[] = []
afterEach(() => closing.splice(0).forEach((close) => close()))
const key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
  .privateKey.export({ format: 'pem', type: 'pkcs8' })
  .toString()

async function listen(server: Server | tls.Server) {
  const open = new Set<Socket>()
  server.on('connection', (s: Socket) => {
    open.add(s)
    s.on('error', () => undefined)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  closing.push(() => {
    server.close()
    open.forEach((s) => s.destroy())
  })
  return (server.address() as AddressInfo).port
}
async function relay(cert?: { key: string; cert: string }) {
  const made = relayServer({ tls: cert })
  closing.push(made.close)
  return listen(made.server)
}
/** A company's proxy. With `box` it opens the encryption with a certificate of its own and looks inside. */
async function proxy(status = 200, box?: { key: string; cert: string }) {
  const asked: string[] = []
  const seen: Buffer[] = []
  const server = createServer()
  server.on('connect', (req, socket: Socket) => {
    asked.push(req.url!)
    if (status !== 200) {
      return socket.end(`HTTP/1.1 ${status} No\r\nContent-Length: 0\r\n\r\n`)
    }
    const port = Number(req.url!.split(':')[1])
    socket.write('HTTP/1.1 200 OK\r\n\r\n')
    const near = box ? new tls.TLSSocket(socket, { isServer: true, ...box }) : socket
    const far = box
      ? tls.connect({ port, host: '127.0.0.1', rejectUnauthorized: false })
      : connect(port, '127.0.0.1')
    for (const end of [near, far]) {
      end.on('error', () => undefined)
      end.on('data', (d: Buffer) => seen.push(d))
    }
    near.pipe(far).pipe(near)
  })
  return { port: await listen(server), asked, seen }
}
/** Home and laptop through whatever way the network has; what one says the other hears. */
async function talk(url: string) {
  let home: Duplex | undefined
  let open = false
  const host = line.relayHost({
    url,
    roomKey: key,
    onGuest: (pipe) => (home = pipe.on('error', () => undefined)),
    onState: (s) => (open = s === 'open')
  })
  closing.push(host.close)
  await vi.waitFor(() => expect(open).toBe(true), 12000)
  const room = line.relayRoom(publicText(createPrivateKey(key)))
  const guest = await line.relayGuest({ url, room })
  guest.on('error', () => undefined)
  closing.push(() => guest.destroy())
  await vi.waitFor(() => expect(home).toBeTruthy(), 10_000)
  const heard = new Promise((done) => home!.once('data', (d: Buffer) => done(d.toString())))
  guest.write('hello')
  expect(await heard).toBe('hello')
}
const guest = (url: string) => line.relayGuest({ url, room: 'r'.repeat(43) })

it('goes through the proxy the system names, both ends', async () => {
  const at = await relay()
  const p = await proxy()
  line.network.ways = async () => `PROXY 127.0.0.1:${p.port}`
  await talk(`ws://localhost:${at}`)
  // The home computer, its line for the guest, the guest.
  expect(p.asked).toEqual(Array(3).fill(`localhost:${at}`))
})
it('takes the next way when the first leads nowhere', async () => {
  const at = await relay()
  const no = await proxy(403)
  line.network.ways = async () =>
    `SOCKS5 a:1; PROXY 127.0.0.1:1; PROXY 127.0.0.1:${no.port}; DIRECT`
  await talk(`ws://localhost:${at}`)
  expect(no.asked).toHaveLength(3)
})
it('says so when the proxy asks for a sign-in, and never goes around it', async () => {
  const at = await relay()
  const p = await proxy(407)
  line.network.ways = async () => `PROXY 127.0.0.1:${p.port}`
  await expect(guest(`ws://localhost:${at}`)).rejects.toThrow('asks for a sign-in')
})
it('gives up on a proxy that answers one byte at a time, and leaves nothing open', async () => {
  let open = 0
  const slow = createServer()
  slow.on('connect', (_req, socket: Socket) => {
    open++
    const drip = setInterval(() => socket.write('H'), 300)
    socket.on('close', () => (clearInterval(drip), open--))
  })
  const port = await listen(slow)
  line.network.ways = async () => `PROXY 127.0.0.1:${port}`
  await expect(guest('ws://localhost:1')).rejects.toThrow('could not be reached')
  await vi.waitFor(() => expect(open).toBe(0), 10_000)
  // Somebody who gives up earlier takes it along.
  const gone = new AbortController()
  const asked = line.relayGuest({
    url: 'ws://localhost:1',
    room: 'r'.repeat(43),
    signal: gone.signal
  })
  await vi.waitFor(() => expect(open).toBe(1), 10_000)
  gone.abort()
  await expect(asked).rejects.toThrow()
  await vi.waitFor(() => expect(open).toBe(0), 10_000)
}, 20000)

function openssl() {
  try {
    return !!execFileSync('openssl', ['version'])
  } catch {
    return false
  }
}
function certificate() {
  const dir = mkdtempSync(join(tmpdir(), 'relay-'))
  try {
    const args =
      'req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost -keyout k -out c'
    execFileSync('openssl', args.split(' '), { cwd: dir, stdio: 'ignore' })
    return {
      key: readFileSync(join(dir, 'k'), 'utf8'),
      cert: readFileSync(join(dir, 'c'), 'utf8')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
it.skipIf(!openssl())('works behind a company box only when the computer trusts it', async () => {
  const own = certificate()
  const box = certificate()
  const at = await relay(own)
  const p = await proxy(200, box)
  line.network.ways = async () => `PROXY 127.0.0.1:${p.port}`
  await expect(guest(`wss://localhost:${at}`)).rejects.toThrow('could not be reached')
  expect(Buffer.concat(p.seen).toString('latin1')).not.toContain('GET /')
  const before = tls.getCACertificates('default')
  closing.push(() => tls.setDefaultCACertificates(before))
  tls.setDefaultCACertificates([...before, box.cert])
  vi.resetModules()
  line = await import('./relay-line')
  line.network.ways = async () => `PROXY 127.0.0.1:${p.port}`
  await talk(`wss://localhost:${at}`)
  // It sees what the relay sees: that is why Director's own encryption runs inside.
  expect(Buffer.concat(p.seen).toString('latin1')).toContain('GET /')
})
