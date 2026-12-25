import { createServer } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { TLSSocket } from 'node:tls'
import { WebSocketServer, type WebSocket } from 'ws'
import { pem } from './remote-cert'
import { relayHost, relayUrl, type RelayState } from './relay-line'
import { FRAME, lineKey } from './remote-wire'

/** Somebody who came through the relay. */
export type Caller = {
  ip: string
  /** Shown to be wanted here: let in, or waiting for the person at this computer. Never pushed out. */
  known?: boolean
}
type Accept = (
  share: string,
  ip: string,
  upgrade: (then: (ws: WebSocket) => void) => void,
  /** What the check code of this very connection is made with. */
  key: Uint8Array,
  caller?: Caller
) => boolean
type Store = { key: string; certificate: string; roomKey?: string }

/**
 * What stands behind the door: TLS 1.3 only. It answers a WebSocket for a share that is on, and
 * a phone where the person let phones in. A slow or silent caller is cut.
 */
function answering(
  store: Store,
  accept: Accept,
  phones?: (req: IncomingMessage, res: ServerResponse) => boolean,
  caller?: Caller
) {
  const server = createServer({
    key: store.key,
    cert: pem(store.certificate),
    minVersion: 'TLSv1.3',
    handshakeTimeout: 5000,
    // A caller that connects and then sends no request is looked for every second, not every 30.
    connectionsCheckingInterval: 1000
  })
  server.headersTimeout = server.requestTimeout = 5000
  // A caller that says nothing at all is cut too; a socket that became a WebSocket is exempt.
  server.timeout = 5000
  server.maxConnections = 24
  server.on('request', (req, res) => {
    if (!phones?.(req, res)) {
      res.writeHead(404).end()
    }
  })
  server.on('tlsClientError', () => undefined)
  // Later on, one caller that could not be taken in is no reason to end the program.
  server.on('error', () => undefined)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: FRAME })
  server.on('upgrade', (req, socket, head) => {
    const share = /^\/([\w-]{12})$/.exec(req.url ?? '')?.[1] ?? ''
    const ip = caller?.ip ?? req.socket.remoteAddress ?? ''
    const upgrade = (then: (ws: WebSocket) => void) =>
      sockets.handleUpgrade(req, socket, head, then)
    if (!accept(share, ip, upgrade, lineKey(req.socket as TLSSocket), caller)) {
      socket.destroy()
    }
  })
  return { server, sockets }
}
/** The door on this computer's own network: the chosen address, and `port` if it is free, else one the system picks. */
export async function openListener(
  store: Store,
  to: string,
  phones: (req: IncomingMessage, res: ServerResponse) => boolean,
  accept: Accept,
  port = 0
) {
  const { server, sockets } = answering(store, accept, phones)
  const listen = (at: number) =>
    new Promise<void>((done, fail) => {
      server.once('error', fail)
      server.listen(at, to, () => {
        server.off('error', fail)
        done()
      })
    })
  await listen(port).catch((error) => (port ? listen(0) : Promise.reject(error)))
  const bound = server.address()
  return {
    port: typeof bound === 'object' && bound ? bound.port : 0,
    close() {
      sockets.close()
      server.close()
      server.closeAllConnections()
    }
  }
}
/** So many callers from the relay may be here without having shown what they are, and so many in all. */
const STRANGERS = 16
const CALLERS = 32
/** Within this a caller has made its TLS connection and asked for a share, or it is cut. */
const HURRY = 10000

/**
 * The door at the relay: no port of this computer is opened. Each caller gets a server of its own
 * that listens nowhere: it is handed the caller's bytes, and TLS runs as on the network. Callers are
 * counted here, before TLS; a stranger only ever pushes out another stranger. No phones: a browser
 * cannot come this way. `patient`: it goes on trying when the relay cannot be reached at first.
 */
export async function openRelay(
  store: Store,
  relay: string,
  accept: Accept,
  onState: (state: RelayState) => void,
  patient = false
) {
  const here = new Map<Duplex, Caller>()
  function room() {
    const strangers = [...here].filter(([, c]) => !c.known)
    if (strangers.length >= STRANGERS || here.size >= CALLERS) {
      const count = (ip: string) => strangers.filter(([, c]) => c.ip === ip).length
      // The oldest one of the address with the most: a map keeps the order they came in.
      const [out] = strangers.sort(([, a], [, b]) => count(b.ip) - count(a.ip))
      out?.[0].destroy()
      here.delete(out?.[0])
    }
    return here.size < CALLERS
  }
  function onGuest(pipe: Duplex, ip: string) {
    pipe.on('error', () => undefined)
    if (!room()) {
      return void pipe.destroy()
    }
    const caller: Caller = { ip }
    here.set(pipe, caller)
    const timer = setTimeout(() => pipe.destroy(), HURRY)
    pipe.on('close', () => {
      clearTimeout(timer)
      here.delete(pipe)
    })
    const asked: Accept = (...call) => {
      const taken = accept(...call)
      if (taken) {
        clearTimeout(timer)
      }
      return taken
    }
    answering(store, asked, undefined, caller).server.emit('connection', pipe)
  }
  let host: ReturnType<typeof relayHost> | undefined
  const close = () => {
    host?.close()
    here.forEach((_caller, pipe) => pipe.destroy())
  }
  try {
    await new Promise<void>((done, fail) => {
      host = relayHost({
        url: relayUrl(relay),
        roomKey: store.roomKey!,
        onGuest,
        onState(state) {
          if (state === 'open' || patient) {
            done()
          } else if (state !== 'connecting') {
            fail(new Error(`relay ${state}`))
          }
          onState(state)
        }
      })
    })
  } catch (error) {
    close()
    throw error
  }
  return { port: 0, close }
}
/** Runs one step of starting to share: the real error goes into the log, a plain sentence to the person. */
export async function plainly<T>(
  audit: (line: string) => void,
  what: string,
  sentence: string,
  job: () => T | Promise<T>
): Promise<T> {
  try {
    return await job()
  } catch (error) {
    audit(`remote: ${what}: ${String(error)}`)
    throw new Error(sentence)
  }
}
