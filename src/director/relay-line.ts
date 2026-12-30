import { operation } from './stall-watch'
import { createHash, createPrivateKey, sign } from 'node:crypto'
import { request } from 'node:http'
import { connect as plain, isIP, type Socket } from 'node:net'
import { Duplex } from 'node:stream'
import * as tls from 'node:tls'
import WebSocket from 'ws'
import {
  BLOCK,
  CLOSE,
  STEP,
  WINDOW,
  proofText,
  weigh
} from '../../cloud/apps/director-relay/src/protocol'
import { b64, publicText } from './remote-wire'

/** What the way through a relay is doing. refused: it will not try again by itself. */
export type RelayState = 'connecting' | 'open' | 'lost' | 'refused'
export type RelayHost = {
  /** wss://<relay>, from relayUrl. */
  url: string
  /** The private key (PEM, P-384) of the room, used for nothing else: never the key of the TLS certificate. */
  roomKey: string
  /** Somebody came through the relay: raw bytes, the TLS connection runs inside. */
  onGuest: (pipe: Duplex, from: string) => void
  onState: (state: RelayState) => void
}
/** The address of a relay as its setting and the link name it: a host, with a port if it is not 443. */
export function relayUrl(relay: string): string {
  // Inside this computer (tests) it is spoken to plainly; everywhere else only over TLS.
  const here = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(relay)
  return `${here ? 'ws' : 'wss'}://${relay}`
}
/** The room of a computer: a digest of the room's public key (publicText of roomKey), 43 letters. */
export function relayRoom(roomPublicKey: string): string {
  return b64(createHash('sha256').update(Buffer.from(roomPublicKey, 'base64url')).digest())
}
const ANSWER = 15000
/** Pings of the WebSocket itself: a relay answers them in its sleep. */
const BEAT = 30000
const waits = [1000, 2000, 4000, 8000, 15000, 30000, 60000]
/** No more lines than this from a relay, whatever it says: ours lets fewer in. */
const MOST = 32

/** How this computer gets out, as its system says it: "DIRECT", "PROXY host:port", several with ";". */
export const network = { ways: async (_url: string) => 'DIRECT' }
/** One step of a way: a dead proxy leaves time for the next one. */
const HOP = 5000
const SIGN_IN = 'The network here has a proxy that asks for a sign-in. Director cannot use it.'

/** A company's own certificates, as the system knows them, beside the usual ones. Only for the way to the relay. */
let known: string[] | undefined
function certificates() {
  try {
    known ??= [...tls.getCACertificates('default'), ...tls.getCACertificates('system')]
  } catch {
    // The usual ones alone.
  }
  return known
}
/** Asks a proxy for a line to the relay: from there on it only passes bytes on. */
function tunnel(proxy: string, to: string, stop: AbortSignal) {
  return new Promise<Socket>((done, fail) => {
    const [, host, port = '80'] = /^(.+?)(?::(\d+))?$/.exec(proxy)!
    const ask = request({
      host,
      port,
      method: 'CONNECT',
      path: to,
      headers: { host: to },
      signal: stop
    })
    // One time for all of it: an answer that trickles in is none.
    const late = setTimeout(() => ask.destroy(new Error('The proxy did not answer.')), HOP)
    ask.on('close', () => clearTimeout(late))
    ask.on('error', fail)
    ask.on('connect', (answer, socket: Socket) => {
      clearTimeout(late)
      if (answer.statusCode === 200) {
        return done(socket)
      }
      socket.destroy()
      fail(new Error(answer.statusCode === 407 ? SIGN_IN : 'The proxy refused.'))
    })
    ask.on('response', (answer) => {
      ask.destroy()
      fail(new Error(answer.statusCode === 407 ? SIGN_IN : 'The proxy refused.'))
    })
    ask.end()
  })
}
/** The first of the system's ways that leads to the relay. */
async function reach(url: string, stop: AbortSignal) {
  const { protocol, hostname: host, port: named } = new URL(url)
  const secure = protocol === 'wss:'
  const port = Number(named) || (secure ? 443 : 80)
  const ways = await network.ways(`${secure ? 'https' : 'http'}://${host}:${port}/`)
  let why = new Error('No way out of this network.')
  for (const way of ways.split(';').map((w) => w.trim())) {
    const proxy = /^PROXY\s+(\S+)$/i.exec(way)?.[1]
    if (!proxy && !/^DIRECT$/i.test(way)) {
      continue
    }
    let socket: Socket | undefined
    try {
      socket = proxy ? await tunnel(proxy, `${host}:${port}`, stop) : undefined
      const line = secure
        ? tls.connect({
            ...(socket ? { socket } : { port }),
            host,
            // An address is no name: it is checked as an address.
            servername: isIP(host) ? '' : host,
            ca: certificates(),
            // Always, whatever the environment of this program says.
            rejectUnauthorized: true
          })
        : (socket ?? plain({ host, port }))
      stop.addEventListener('abort', () => line.destroy())
      if (secure || !socket) {
        await opened(line, secure ? 'secureConnect' : 'connect')
      }
      stop.throwIfAborted()
      return line
    } catch (error) {
      socket?.destroy()
      if (stop.aborted) {
        throw error
      }
      // That a proxy asks for a sign-in says more than what failed after it.
      why = why.message === SIGN_IN ? why : (error as Error)
    }
  }
  throw why
}
function opened(line: Socket, when: string) {
  return new Promise<void>((done, fail) => {
    const late = setTimeout(() => line.destroy(new Error('No answer.')), HOP)
    line.once('error', fail)
    line.once('close', () => fail(new Error('It was closed.')))
    line.once(when, () => {
      clearTimeout(late)
      line.off('error', fail)
      done()
    })
  })
}
function dial(url: string) {
  const stop = new AbortController()
  const ws = operation(
    'WebSocket setup',
    () =>
      new WebSocket(url, {
        createConnection: ((
          _options: unknown,
          done: (error: Error | null, line?: Socket) => void
        ) => void reach(url, stop.signal).then((line) => done(null, line), done)) as never,
        maxPayload: BLOCK,
        handshakeTimeout: ANSWER,
        perMessageDeflate: false
      })
  )
  let answered = true
  const beat = setInterval(
    () =>
      operation('relay timer', () => {
        if (!answered) {
          return ws.terminate()
        }
        answered = false
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping()
        }
      }),
    BEAT
  )
  ws.on('pong', () => (answered = true))
  ws.on('open', () => (answered = true))
  ws.on('close', () => {
    clearInterval(beat)
    stop.abort()
  })
  // What went wrong is followed by 'close'.
  ws.on('error', () => undefined)
  return ws
}
const message = (data: WebSocket.RawData) => {
  try {
    return (JSON.parse(data.toString()) ?? {}) as Record<string, unknown>
  } catch {
    return {}
  }
}
/**
 * The bytes of one line, both ways. Only so much goes out before the other side says it took it, so
 * a slow side holds up the one that sends, and nothing piles up between them.
 */
function pipeOf(ws: WebSocket) {
  let owed = 0,
    taken = 0,
    unread = 0
  let left: Buffer = Buffer.alloc(0)
  let sent: (() => void) | undefined
  function push() {
    while (left.length && owed + weigh(Math.min(left.length, BLOCK)) <= WINDOW) {
      const block = left.subarray(0, BLOCK)
      left = left.subarray(BLOCK)
      owed += weigh(block.length)
      ws.send(block)
    }
    if (!left.length) {
      const done = sent
      sent = undefined
      done?.()
    }
  }
  function took(weight: number) {
    taken += weight
    if (taken >= STEP && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ t: 'took', n: taken }))
      taken = 0
    }
  }
  const pipe = new Duplex({
    read() {
      const now = unread
      unread = 0
      took(now)
    },
    write(block: Buffer, _encoding, done) {
      left = block
      sent = done
      push()
    },
    writev(blocks, done) {
      left = Buffer.concat(blocks.map((b) => b.chunk as Buffer))
      sent = done
      push()
    },
    final(done) {
      ws.close(1000)
      done()
    },
    destroy(error, done) {
      ws.close(1000)
      done(error)
    }
  })
  ws.on('message', (data, binary) => {
    if (!binary) {
      const { t, n } = message(data)
      if (t !== 'took' || !Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > owed) {
        return void pipe.destroy()
      }
      owed -= n as number
      return push()
    }
    const block = data as Buffer
    const weight = weigh(block.length)
    if (unread + taken + weight > WINDOW) {
      return void pipe.destroy()
    }
    if (pipe.push(block)) {
      took(weight)
    } else {
      unread += weight
    }
    return undefined
  })
  ws.on('close', () => {
    // What came before the end is still read.
    pipe.push(null)
    if (pipe.writableLength || sent) {
      pipe.destroy()
    } else {
      pipe.end()
    }
  })
  return pipe
}
/** Waits for the other end to be there; then the line is only bytes. */
function joined(ws: WebSocket) {
  return new Promise<Duplex>((done, fail) => {
    let status = 0
    let signIn = false
    const timer = setTimeout(() => ws.terminate(), ANSWER)
    const closed = () => {
      clearTimeout(timer)
      fail(new Error(signIn ? SIGN_IN : why(status)))
    }
    ws.on('error', (error) => (signIn = error.message === SIGN_IN))
    ws.on('unexpected-response', (_req, res) => {
      status = res.statusCode ?? 0
      ws.terminate()
    })
    ws.once('close', closed)
    ws.once('message', (data) => {
      clearTimeout(timer)
      ws.off('close', closed)
      if (message(data).t === 'go') {
        done(pipeOf(ws))
      } else {
        ws.terminate()
        fail(new Error(why(0)))
      }
    })
  })
}
const why = (status: number) =>
  status === 404
    ? 'The other computer is not connected to the relay right now.'
    : status === 429 || status === 503
      ? 'The relay is busy. Try again in a minute.'
      : 'The relay could not be reached.'

/** Waits at the relay for guests; comes back by itself after a break. */
export function relayHost(way: RelayHost): { close: () => void } {
  const key = createPrivateKey(way.roomKey)
  const room = relayRoom(publicText(key))
  const base = `${way.url}/${room}`
  const lines = new Set<WebSocket>()
  let closed = false,
    tries = 0
  let ws: WebSocket | undefined
  let again: ReturnType<typeof setTimeout> | undefined
  function guest(ticket: unknown, from: unknown) {
    if (typeof ticket !== 'string' || !/^[\w-]{32}$/.test(ticket) || lines.size >= MOST) {
      return
    }
    const line = dial(`${base}/take/${ticket}`)
    lines.add(line)
    line.on('close', () => lines.delete(line))
    const address = String(from ?? '').replace(/[^\w.:]/g, '')
    // A guest that left again meanwhile is nobody's loss.
    joined(line).then(
      (pipe) => (closed ? pipe.destroy() : way.onGuest(pipe, address.slice(0, 64))),
      () => undefined
    )
  }
  function connect() {
    way.onState('connecting')
    const mine = (ws = dial(`${base}/home`))
    const timer = setTimeout(() => mine.terminate(), ANSWER)
    mine.on('message', (data) => {
      const m = message(data)
      if (m.t === 'nonce' && typeof m.nonce === 'string' && /^[\w-]{32}$/.test(m.nonce)) {
        const text = proofText(new URL(way.url).host, room, m.nonce)
        const proof = sign('sha384', text, { key, dsaEncoding: 'ieee-p1363' })
        mine.send(JSON.stringify({ t: 'home', key: publicText(key), proof: b64(proof) }))
      } else if (m.t === 'open') {
        clearTimeout(timer)
        tries = 0
        way.onState('open')
      } else if (m.t === 'guest') {
        guest(m.ticket, m.from)
      }
    })
    mine.on('close', (code) => {
      clearTimeout(timer)
      if (closed) {
        return
      }
      // Not ours, or this computer connected a second time: trying on would only throw the other out.
      if (code === CLOSE.proof || code === CLOSE.replaced) {
        closed = true
        return way.onState('refused')
      }
      const pause = waits[Math.min(tries++, waits.length - 1)]
      // Not all at the same moment when a relay comes back.
      again = setTimeout(connect, pause * (0.75 + Math.random() / 2))
      way.onState('lost')
    })
  }
  connect()
  return {
    close() {
      closed = true
      clearTimeout(again)
      ws?.terminate()
      lines.forEach((line) => line.close(1000))
    }
  }
}
/** One connection to the computer of that room. Fails with a plain sentence. */
export async function relayGuest(to: {
  url: string
  room: string
  signal?: AbortSignal
}): Promise<Duplex> {
  to.signal?.throwIfAborted()
  const ws = dial(`${to.url}/${to.room}/guest`)
  const stop = () => ws.terminate()
  to.signal?.addEventListener('abort', stop)
  try {
    return await joined(ws)
  } finally {
    to.signal?.removeEventListener('abort', stop)
  }
}
