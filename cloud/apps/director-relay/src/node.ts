// The relay as a plain program, for tests and for a server of one's own.
import { createServer as plain } from 'node:http'
import { createServer as secure } from 'node:https'
import { WebSocketServer } from 'ws'
import { BLOCK } from './protocol'
import { customer, perMinute, relayRoom, wayOf, type Line } from './room'

const SOCKETS = 4000
const PER_ADDRESS = 64

/**
 * `name` is the address people use for it (example.org, or example.org:8443): the home computer signs
 * it, so that its proof is of no use at any other relay. Without `tls` something in front must do it,
 * and `behind` says so: the caller's address is then the last one that program wrote down.
 */
export function relayServer(to: {
  name?: string
  tls?: { key: string; cert: string }
  behind?: boolean
  now?: () => number
}) {
  const server = to.tls ? secure({ ...to.tls, minVersion: 'TLSv1.2' }) : plain()
  server.on('request', (_req, res) => res.writeHead(404).end())
  // Also those that never ask for anything.
  server.maxConnections = SOCKETS + 1000
  server.headersTimeout = server.requestTimeout = 10000
  const upgrades = new WebSocketServer({
    noServer: true,
    maxPayload: BLOCK,
    perMessageDeflate: false
  })
  const rooms = new Map<string, { lines: Set<Line>; room: ReturnType<typeof relayRoom> }>()
  const calls = perMinute(60, to.now)
  const open = new Map<string, number>()
  let sockets = 0
  server.on('upgrade', (req, socket, head) => {
    const refuse = (status: number) => {
      socket.end(`HTTP/1.1 ${status} No\r\nConnection: close\r\n\r\n`, () => socket.destroy())
      // Also when the caller does not even read its refusal.
      setTimeout(() => socket.destroy(), 5000).unref()
    }
    socket.on('error', () => socket.destroy())
    const way = wayOf(req.url ?? '')
    if (!way || req.headers.origin) {
      return refuse(404)
    }
    const told = to.behind ? String(req.headers['x-forwarded-for'] ?? '') : ''
    const from = told.split(',').at(-1)!.trim().slice(0, 64) || (req.socket.remoteAddress ?? '')
    const who = customer(from)
    // The home computer fetching a guest is not counted: strangers would use up its share.
    if (way.role !== 'data' && (!calls(`${way.role} ${who}`) || (open.get(who) ?? 0) >= PER_ADDRESS)) {
      return refuse(429)
    }
    if (sockets >= SOCKETS) {
      return refuse(503)
    }
    let here = rooms.get(way.room)
    if (!here) {
      if (way.role !== 'home') {
        return refuse(404)
      }
      const lines = new Set<Line>()
      here = { lines, room: relayRoom(() => [...lines], to.now) }
      rooms.set(way.room, here)
    }
    const { lines, room } = here
    const place = room.enter(way, to.name ?? req.headers.host ?? '', from)
    if (typeof place === 'number') {
      return refuse(place)
    }
    upgrades.handleUpgrade(req, socket, head, (ws) => {
      sockets++
      open.set(who, (open.get(who) ?? 0) + 1)
      const line: Line = {
        ...place,
        send: (data) => ws.send(data),
        close(code) {
          ws.close(code)
          // Whoever does not answer the goodbye is cut.
          setTimeout(() => ws.terminate(), 5000).unref()
        }
      }
      lines.add(line)
      // One message after the other: a proof takes a moment to check.
      let turn = Promise.resolve()
      ws.on('message', (data: Buffer, binary) => {
        if (line.spot.role === 'home') {
          turn = turn.then(() => room.message(line, binary ? data : data.toString()))
        } else {
          void room.message(line, binary ? data : data.toString())
        }
      })
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        lines.delete(line)
        room.closed(line)
        sockets--
        const left = open.get(who)! - 1
        left ? open.set(who, left) : open.delete(who)
        if (!lines.size) {
          rooms.delete(way.room)
        }
      })
      room.opened(line)
    })
    // A request that was no proper one opened nothing.
    if (!lines.size) {
      rooms.delete(way.room)
    }
  })
  const sweeping = setInterval(() => rooms.forEach(({ room }) => room.sweep()), 15000)
  sweeping.unref()
  return {
    server,
    close() {
      clearInterval(sweeping)
      upgrades.clients.forEach((ws) => ws.terminate())
      server.close()
      server.closeAllConnections()
    }
  }
}
