// The relay at Cloudflare: one small object for each room. It sleeps while nothing is passed on, also
// with everybody still connected; what it must know then hangs on the sockets.
import { DurableObject } from 'cloudflare:workers'
import { customer, perMinute, relayRoom, wayOf, type Line, type Spot } from './room'

type Env = { ROOMS: DurableObjectNamespace<Room>; CALLS: RateLimit }
const nothing = (status: number) => new Response(null, { status })
const address = (request: Request) => request.headers.get('cf-connecting-ip') ?? ''
// Kept by each copy of this program for itself; CALLS counts for a whole place of Cloudflare's.
const calls = perMinute(60)

export default {
  async fetch(request: Request, env: Env) {
    const way = wayOf(new URL(request.url).pathname)
    // A web page has no business here: a browser always says where a page came from.
    if (
      !way ||
      request.headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
      request.headers.has('origin')
    ) {
      return nothing(404)
    }
    // The home computer fetching a guest is not counted: strangers would use up its share.
    const key = `${way.role} ${customer(address(request))}`
    if (way.role !== 'data' && !(calls(key) && (await env.CALLS.limit({ key })).success)) {
      return nothing(429)
    }
    return env.ROOMS.get(env.ROOMS.idFromName(way.room)).fetch(request)
  }
} satisfies ExportedHandler<Env>

export class Room extends DurableObject<Env> {
  private readonly room = relayRoom(() => this.ctx.getWebSockets().map((ws) => this.line(ws)))

  private line(ws: WebSocket): Line {
    const gone: Spot = { role: 'gone', from: '', since: 0, heard: 0, owed: 0 }
    return {
      // Also there when the socket is closed, when what hangs on it may be gone.
      ticket: this.ctx.getTags(ws)[0] ?? '',
      get spot() {
        return (ws.deserializeAttachment() as Spot | null) ?? gone
      },
      set spot(spot) {
        ws.serializeAttachment(spot)
      },
      send: (data) => quietly(() => ws.send(data)),
      close: (code) => quietly(() => ws.close(code))
    }
  }
  async fetch(request: Request) {
    const url = new URL(request.url)
    const place = this.room.enter(wayOf(url.pathname)!, url.host, address(request))
    if (typeof place === 'number') {
      return nothing(place)
    }
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server, place.ticket ? [place.ticket] : [])
    server.serializeAttachment(place.spot)
    this.room.opened(this.line(server))
    return new Response(null, { status: 101, webSocket: client })
  }
  webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    return this.room.message(this.line(ws), data)
  }
  webSocketClose(ws: WebSocket) {
    this.room.closed(this.line(ws))
    quietly(() => ws.close(1000))
  }
  webSocketError(ws: WebSocket) {
    this.room.closed(this.line(ws))
  }
}
/** A socket that is just closing takes nothing any more: its end follows by itself. */
function quietly(job: () => void) {
  try {
    job()
  } catch {
    // It is gone.
  }
}
