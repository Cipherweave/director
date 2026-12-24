// One room of the relay: a home computer waits in it, guests come, each guest gets a line of its own to
// it. Nothing here belongs to a platform, and all there is to know hangs on the sockets themselves
// (their spot), so a room can be put to sleep and woken without losing anything. Contents are never
// looked at, kept or logged.
import { BLOCK, CLOSE, STEP, WINDOW, proofText, weigh } from './protocol'

type Role = 'home' | 'guest' | 'data'
/** data: the home computer's end of the line of one guest. */
export type Spot = {
  role: Role | 'gone'
  from: string
  /** Since when it is here, and when it last said something. */
  since: number
  heard: number
  /** home: whose room it says this is, and the number it has to sign. Without a number: it did. */
  relay?: string
  room?: string
  nonce?: string
  proven?: boolean
  /** guest, data: both ends are here; and what went to this one that it has not taken yet. */
  paired?: boolean
  owed: number
}
export type Line = {
  /** The same for both ends of one line, empty for the home computer itself. */
  readonly ticket: string
  /** Set as a whole: the platform keeps it with the socket. */
  spot: Spot
  send: (data: string | Uint8Array | ArrayBuffer) => void
  close: (code: number) => void
}
export type Way = { room: string; role: Role; ticket: string }

const ROOM = 24
const PER_ADDRESS = 8
const UNPROVEN = 8
/** The home computer cuts whoever has not shown what they are by then: who stays longer is wanted there. */
const STRANGER = 20000
const ANSWER = 15000
const IDLE = 10 * 60000

/** /<room>/home, /<room>/guest, /<room>/take/<ticket> */
export function wayOf(path: string): Way | undefined {
  const m = /^\/([\w-]{43})\/(?:(home|guest)|take\/([\w-]{32}))$/.exec(path)
  return m ? { room: m[1], role: (m[2] as Role) ?? 'data', ticket: m[3] ?? '' } : undefined
}
/** Whom an address belongs to: of the new long ones one customer has a whole block. */
export function customer(address: string) {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
  if (v4 || !address.includes(':')) {
    return v4 ?? address.slice(0, 64)
  }
  const [head, tail] = address.toLowerCase().split('::')
  const groups = head.split(':').filter(Boolean)
  const after = tail === undefined ? 0 : tail.split(':').filter(Boolean).length
  while (tail !== undefined && groups.length + after < 8) {
    groups.push('0')
  }
  return groups.slice(0, 4).join(':')
}
/** At most so many in a minute for each key. It forgets, and never grows without end. */
export function perMinute(limit: number, now = Date.now, most = 10000) {
  const seen = new Map<string, { count: number; until: number }>()
  return (key: string) => {
    const at = now()
    let entry = seen.get(key)
    if (!entry || entry.until <= at) {
      seen.delete(key)
      entry = { count: 0, until: at + 60000 }
      seen.set(key, entry)
      if (seen.size > most) {
        seen.delete(seen.keys().next().value!)
      }
    }
    return ++entry.count <= limit
  }
}
const text = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const bytes = (words: string) =>
  Uint8Array.from(atob(words.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
const fresh = () => text(crypto.getRandomValues(new Uint8Array(24)))

/** Whether this key belongs to the room, and signed this number for this relay. */
async function owns(spot: Spot, nonce: string, answer: unknown) {
  try {
    const { t, key, proof } = answer as Record<string, unknown>
    if (t !== 'home' || typeof key !== 'string' || typeof proof !== 'string') {
      return false
    }
    const raw = bytes(key)
    if (text(new Uint8Array(await crypto.subtle.digest('SHA-256', raw))) !== spot.room) {
      return false
    }
    const curve = { name: 'ECDSA', namedCurve: 'P-384' }
    const known = await crypto.subtle.importKey('spki', raw, curve, false, ['verify'])
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-384' },
      known,
      bytes(proof),
      proofText(spot.relay!, spot.room!, nonce)
    )
  } catch {
    return false
  }
}

export function relayRoom(sockets: () => Line[], now = Date.now) {
  const calls = perMinute(300, now)
  const callsOf = perMinute(20, now, 1000)
  const lines = (role: Role) => sockets().filter((l) => l.spot.role === role)
  const home = () => lines('home').find((l) => l.spot.proven)
  const change = (line: Line, more: Partial<Spot>) => (line.spot = { ...line.spot, ...more })
  function cut(line: Line, code: number) {
    change(line, { role: 'gone' })
    line.close(code)
  }
  /** Both ends of one line. */
  function end(ticket: string, code: number) {
    for (const line of sockets()) {
      if (ticket && line.ticket === ticket && line.spot.role !== 'gone') {
        cut(line, code)
      }
    }
  }
  /** Makes place among strangers: the oldest one of whoever brought the most. Never one that is wanted. */
  function crowded(strangers: Line[]) {
    const from = new Map<string, Line[]>()
    for (const line of strangers) {
      const who = customer(line.spot.from)
      from.set(who, [...(from.get(who) ?? []), line])
    }
    const [most] = [...from.values()].sort((a, b) => b.length - a.length)
    const out = most?.sort((a, b) => a.spot.since - b.spot.since)[0]
    if (out) {
      cut(out, CLOSE.room)
      end(out.ticket, CLOSE.room)
    }
    return !!out
  }
  /** What stands idle or never said what it is goes: looked at whenever somebody comes. */
  function sweep() {
    const at = now()
    for (const line of sockets()) {
      const { role, since, proven, paired } = line.spot
      if ((role === 'home' && !proven) || (role === 'guest' && !paired)) {
        if (at - since > ANSWER) {
          cut(line, CLOSE.room)
        }
      } else if (role === 'guest') {
        // One that only listens is not idle while the other end talks.
        const both = sockets().filter((l) => l.ticket === line.ticket)
        if (at - Math.max(...both.map((l) => l.spot.heard)) > IDLE) {
          end(line.ticket, CLOSE.room)
        }
      }
    }
  }
  return {
    sweep,
    /** Somebody is at the door: a refusal (an HTTP status) or its place. */
    enter(way: Way, relay: string, from: string): number | { ticket: string; spot: Spot } {
      sweep()
      const at = now()
      const spot: Spot = { role: way.role, from, since: at, heard: at, owed: 0 }
      if (way.role === 'home') {
        const strangers = lines('home').filter((l) => !l.spot.proven)
        if (strangers.length >= UNPROVEN) {
          crowded(strangers)
        }
        return { ticket: '', spot: { ...spot, relay, room: way.room, nonce: fresh() } }
      }
      if (way.role === 'data') {
        const guest = lines('guest').find((l) => l.ticket === way.ticket)
        return guest && !guest.spot.paired ? { ticket: way.ticket, spot } : 404
      }
      if (!home()) {
        return 404
      }
      const guests = lines('guest')
      const own = guests.filter((l) => customer(l.spot.from) === customer(from))
      // What the room can take is spent only on callers whose own share is not used up.
      if (own.length >= PER_ADDRESS || !callsOf(customer(from)) || !calls('')) {
        return 429
      }
      const strangers = guests.filter((l) => at - l.spot.since < STRANGER)
      if (guests.length >= ROOM && !crowded(strangers)) {
        return 429
      }
      return { ticket: fresh(), spot }
    },
    /** It came in. */
    opened(line: Line) {
      const { role, nonce, from } = line.spot
      if (role === 'home') {
        line.send(JSON.stringify({ t: 'nonce', nonce }))
      } else if (role === 'guest') {
        home()?.send(JSON.stringify({ t: 'guest', ticket: line.ticket, from }))
      } else {
        for (const one of sockets()) {
          if (one.ticket === line.ticket && one.spot.role !== 'gone') {
            change(one, { paired: true, heard: now() })
            one.send('{"t":"go"}')
          }
        }
      }
    },
    async message(line: Line, data: string | Uint8Array | ArrayBuffer) {
      const { role, nonce, paired, owed } = line.spot
      if (role === 'gone') {
        return
      }
      if (role === 'home') {
        // It speaks once: the proof. After that it only listens.
        if (!nonce || typeof data !== 'string' || data.length > 2000) {
          return cut(line, CLOSE.rule)
        }
        change(line, { nonce: undefined })
        const answer = read(data)
        if (!(await owns(line.spot, nonce, answer))) {
          return cut(line, CLOSE.proof)
        }
        if (line.spot.role === 'gone') {
          return
        }
        const before = home()
        change(line, { proven: true })
        if (before) {
          cut(before, CLOSE.replaced)
        }
        return line.send('{"t":"open"}')
      }
      const other = lines(role === 'guest' ? 'data' : 'guest').find((l) => l.ticket === line.ticket)
      if (!paired || !other) {
        return end(line.ticket, CLOSE.rule)
      }
      if (typeof data === 'string') {
        // "I took so much": the other side may send as much again.
        const n = data.length < 60 ? (read(data)?.n as number) : 0
        if (!Number.isSafeInteger(n) || n < STEP || n > owed) {
          return end(line.ticket, CLOSE.rule)
        }
        change(line, { owed: owed - n, heard: now() })
        return other.send(JSON.stringify({ t: 'took', n }))
      }
      const weight = weigh(data.byteLength)
      if (!data.byteLength || data.byteLength > BLOCK || other.spot.owed + weight > WINDOW) {
        return end(line.ticket, CLOSE.rule)
      }
      change(line, { heard: now() })
      change(other, { owed: other.spot.owed + weight })
      other.send(data)
    },
    /** A socket closed: the other end of its line goes too. The home computer's lines outlive its own. */
    closed: (line: Line) => end(line.ticket, CLOSE.gone)
  }
}
function read(data: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(data) ?? undefined
  } catch {
    return undefined
  }
}
