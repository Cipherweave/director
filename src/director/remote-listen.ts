import { createServer } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { pem } from './remote-cert'
import { FRAME } from './remote-wire'

/**
 * The one door of the host: TLS 1.3 only, on the chosen address and a port the system picks.
 * It answers a WebSocket for a share that is on, and a phone where the person let phones in. A slow or silent caller is cut.
 */
export async function openListener(
  store: { key: string; certificate: string },
  to: string,
  phones: (req: IncomingMessage, res: ServerResponse) => boolean,
  accept: (share: string, ip: string, upgrade: (then: (ws: WebSocket) => void) => void) => boolean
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
    if (!phones(req, res)) {
      res.writeHead(404).end()
    }
  })
  server.on('tlsClientError', () => undefined)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: FRAME })
  server.on('upgrade', (req, socket, head) => {
    const share = /^\/([\w-]{12})$/.exec(req.url ?? '')?.[1] ?? ''
    const taken = accept(share, req.socket.remoteAddress ?? '', (then) =>
      sockets.handleUpgrade(req, socket, head, then)
    )
    if (!taken) {
      socket.destroy()
    }
  })
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(0, to, done)
  })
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
