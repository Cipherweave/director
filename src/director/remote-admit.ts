import { job } from './job-marks'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Trust } from './remote-trust'
import type { Rights } from './remote-rules'
import type { Caller } from './remote-listen'
import type { Command, View } from './shared'
import { phoneView } from './phone-view'
import { tellView } from './remote-view'
import type { windowFeed } from './window-changes'
import {
  VERSION,
  LINK_LIFE,
  b64,
  deviceKey,
  proved,
  linkCode,
  codeOf,
  freshPart,
  assembler
} from './remote-wire'

/** What the host needs of a connection: a computer's WebSocket, or a phone's line. */
export type Line = {
  readonly OPEN: number
  readonly readyState: number
  readonly bufferedAmount: number
  send: (data: string | Uint8Array) => void
  close: (code?: number) => void
  terminate: () => void
  on: {
    (event: 'message', cb: (data: Buffer, binary: boolean) => void): unknown
    (event: 'error' | 'close', cb: () => void): unknown
  }
}
export type Conn = {
  ws: Line
  /** A phone: it gets a small view, with the words of the one chat it has open. */
  phone?: { open?: string; last?: string }
  /** It came through the relay, where anybody may knock: its wrong tries never end the sharing. */
  caller?: Caller
  ip: string
  who: string
  nonce: string
  /** What the caller calls itself: a claim, nothing more. */
  name: string
  device?: string
  key?: string
  /** For the check code of this very connection; a phone's is made from its link. */
  line?: Uint8Array
  /** This end's part of it: told only to who brought the right link. */
  r: string
  live: boolean
  asked?: boolean
  /** It may send one password now. */
  password?: boolean
  trusted?: boolean
  /** It may do more than look, as far as the share allows that at all. */
  write: boolean
  /** When it was let in, and when its person last did something. */
  since: Moment
  input: Moment
  /** Brings it back without a password after a short break of the line. */
  ticket?: string
  busy: number
  seen: Moment
  kinds: Map<string, number>
  put: ReturnType<typeof assembler>
  /** What this computer has of the view (remote-view.ts); telling: it is just being told more. */
  feed?: ReturnType<typeof windowFeed>
  telling?: boolean
  timer?: ReturnType<typeof setTimeout>
}
export type Hooks = {
  /** The window shows the share's state: draw it again. */
  changed: () => void
  /** Runs one checked command of a guest on the shared Director. */
  run: (
    run: string,
    c: Command,
    who: string,
    out: (id: string, text: string) => void
  ) => Promise<unknown>
  /** It is gone, or these are its rights from now on. */
  left: (who: string, rights?: Rights) => void
  audit: (line: string) => void
}
/** A moment, by the clock and by how long this program has run. */
export type Moment = { clock: number; ran: number }
export const moment = (): Moment => ({ clock: Date.now(), ran: performance.now() })
/** The longer of the two: a clock put back shortens nothing, and sleep counts. */
export const past = (m: Moment) => Math.max(Date.now() - m.clock, performance.now() - m.ran)
export const newConn = (
  ws: Line,
  ip: string,
  phone: boolean,
  line?: Uint8Array,
  caller?: Caller
): Conn => ({
  ws,
  phone: phone ? {} : undefined,
  caller,
  ip,
  line,
  r: freshPart(),
  who: `remote:${randomBytes(6).toString('hex')}`,
  nonce: b64(randomBytes(24)),
  name: '',
  live: false,
  write: false,
  since: moment(),
  input: moment(),
  busy: 0,
  seen: moment(),
  kinds: new Map(),
  put: assembler()
})
export type Share = {
  run: string
  id: string
  /** The most any device may do here; each may do that or less. */
  rights: Rights
  /** The person asked for a phone to be let in: only then does the page for it exist. */
  phone?: boolean
  /** What the guests see; none while nobody is there. */
  view?: View
  /** Makes it as of now, for whoever comes next. */
  make?: () => View
  /** The one link that lets a new device in: used once, gone after ten minutes. */
  link?: { secret: string; made: Moment; used: boolean; confirm: boolean; write: boolean }
  /** Phones that may come back by themselves while this share is on. */
  phones: Map<string, { key: string; write: boolean; input: Moment }>
  /** Computers whose line may have broken: each may come back once within two minutes. */
  tickets: Map<string, { conn: Conn; gone?: Moment }>
  /** Devices that were let in for one connection: told so when they come back. */
  once: Set<string>
  strikes: number
  conns: Set<Conn>
  stale?: boolean
  timer?: ReturnType<typeof setTimeout>
  asking?: {
    conn: Conn
    device: string
    name: string
    phone?: boolean
    /** A phone that was allowed before and was not used for an hour. */
    again?: boolean
    /** It cannot keep its key safely, so it is not to be trusted. */
    keyless?: boolean
    /** What the other screen shows: typed here, never shown here. */
    code: string
    right?: boolean
    wrong: number
    timer: ReturnType<typeof setTimeout>
    answer: (choice: Choice, write: boolean) => Promise<void>
  }
}
/** while: a phone, until sharing stops. trust: a computer, with the password, for three months. */
export type Choice = 'once' | 'while' | 'trust' | 'deny'
export const rightsOf = (share: Share, c: Conn): Rights =>
  c.write && share.rights === 'full' ? 'full' : 'view'
/** So long without input: asked for the password, or to be allowed again. */
export const UNUSED = 3600000
export const usable = (link: Share['link']) => !!link && !link.used && past(link.made) < LINK_LIFE
/** A break this short is the same connection. */
export const SAME = 120000

type Door = {
  fingerprint: string
  trust: Pick<Trust, 'find' | 'trust' | 'needPassword'>
  strike: (share: Share, c: Conn, what: string) => void
  welcome: (share: Share, c: Conn, back?: boolean) => void
  /** Asks a trusted device for the password: nothing else lets it in. */
  ask: (c: Conn) => void
  drop: (c: Conn, reason: string) => void
  send: (c: Conn, message: object) => void
  changed: () => void
}
const same = (a: string, b: string) => {
  const left = Buffer.from(a),
    right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
export const cleanName = (v: unknown) =>
  (typeof v === 'string' ? v : '')
    .replace(/[^\p{L}\p{N} ._'()-]/gu, '')
    .trim()
    .slice(0, 40) || 'Another computer'
/** The same program after a short break: once, with its own key, and trusted still if it was. */
function comesBack(share: Share, c: Conn, ticket: unknown, trust: Door['trust']) {
  const known = typeof ticket === 'string' ? share.tickets.get(ticket) : undefined
  if (!known || c.phone) {
    return false
  }
  share.tickets.delete(ticket as string)
  const old = known.conn
  const away = known.gone ? past(known.gone) : 0
  const trusted = old.trusted && trust.find(c.device, c.key)
  if (old.key !== c.key || away > SAME || (old.trusted && !trusted)) {
    return false
  }
  // What it may do now, not what it could do before the break.
  const write = trusted ? trusted.write : old.write
  Object.assign(c, { write, trusted: old.trusted, since: old.since, input: old.input })
  old.ws.terminate()
  return true
}
/**
 * Decides whether a connection gets in. It must hold the key of its device (signed over this
 * connection's own number, so a recording cannot be replayed), and that alone is never enough: a
 * trusted computer is asked for the password, any other device must bring the one time secret of an
 * unused, unexpired link and wait for the person here, who types the code its screen shows. Only a
 * link made for that spares the person, never for a caller through a relay.
 */
export function admit(share: Share, c: Conn, m: Record<string, unknown>, door: Door) {
  if (m.v !== VERSION) {
    return door.drop(c, 'Update Director on both computers to the same version.')
  }
  const device = deviceKey((m.device as { key?: unknown } | undefined)?.key)
  if (m.fingerprint !== door.fingerprint) {
    return door.strike(share, c, 'fingerprint')
  }
  if (!device || !proved(device.key, m.proof, c.nonce, share.id, door.fingerprint)) {
    return door.strike(share, c, 'device proof')
  }
  const key = (m.device as { key: string }).key
  c.device = device.id
  c.key = key
  c.name = cleanName((m.device as { name?: unknown }).name)
  if (comesBack(share, c, m.ticket, door.trust)) {
    return door.welcome(share, c, true)
  }
  const phone = c.phone && share.phones.get(device.id)
  if (phone && phone.key === key) {
    c.write = phone.write
    return rightsOf(share, c) === 'full' && past(phone.input) > UNUSED
      ? asks(share, c, m, door, c.nonce, true)
      : door.welcome(share, c)
  }
  const link = share.link
  const right = typeof m.secret === 'string' && !!link && same(m.secret, link.secret)
  const trusted = c.phone ? undefined : door.trust.find(device.id, key)
  if (trusted) {
    // It needs no link; one it brought is spent all the same.
    if (right) {
      link.used = true
    }
    return door.ask(c)
  }
  if (typeof m.secret !== 'string' || !link) {
    const once = share.once.has(device.id)
    return door.drop(
      c,
      `This device ${once ? 'was allowed once' : 'is not allowed'}. Ask for a new link.`
    )
  }
  if (!right) {
    return door.strike(share, c, 'secret')
  }
  if (link.used) {
    return door.drop(c, 'This link was already used. Ask for a new link.')
  }
  if (past(link.made) >= LINK_LIFE) {
    return door.drop(c, 'This link has expired. Ask for a new link.')
  }
  if (share.asking) {
    return door.drop(c, BUSY)
  }
  link.used = true
  if (!link.confirm && !c.caller) {
    c.write = link.write && share.rights === 'full'
    if (c.phone) {
      share.phones.set(device.id, { key, write: c.write, input: moment() })
    }
    return door.welcome(share, c)
  }
  asks(share, c, m, door, link.secret)
}
const BUSY = 'The other computer is answering another request. Try again.'
/**
 * The person here decides, after typing the code the other screen shows. A phone makes its code from
 * `secret`: its link's, or the number of this connection when it was allowed before.
 */
function asks(
  share: Share,
  c: Conn,
  m: Record<string, unknown>,
  door: Door,
  secret: string,
  again?: true
) {
  if (share.asking) {
    return door.drop(c, BUSY)
  }
  const [device, key] = [c.device!, c.key!]
  let code: string
  try {
    code = c.phone
      ? linkCode({ share: share.id, fingerprint: door.fingerprint, secret })
      : codeOf(c.line!, c.r, m.s)
  } catch {
    return door.drop(c, 'This connection has no check code. Try again.')
  }
  clearTimeout(c.timer)
  const over = () => {
    clearTimeout(share.asking?.timer)
    share.asking = undefined
  }
  const answer = async (choice: Choice, write: boolean) => {
    if (choice === 'deny') {
      over()
      share.phones.delete(device)
      door.drop(c, 'Refused on the other computer.')
      return door.changed()
    }
    if (!share.asking?.right) {
      throw new Error('Type the code from the other screen first.')
    }
    if ((choice === 'while') !== !!c.phone && choice !== 'once') {
      throw new Error('This device cannot be allowed that way.')
    }
    if (choice === 'trust') {
      if (share.asking.keyless) {
        throw new Error('That computer has no safe place for its key, so it cannot be trusted.')
      }
      door.trust.needPassword()
    }
    over()
    c.write = write && share.rights === 'full'
    if (choice === 'trust') {
      try {
        await door.trust.trust(device, { name: c.name, key, write: c.write })
        door.ask(c)
      } catch {
        door.drop(c, 'This device could not be saved. Try again.')
      }
    } else {
      if (choice === 'while') {
        share.phones.set(device, { key, write: c.write, input: moment() })
      } else {
        share.phones.delete(device)
        share.once.add(device)
      }
      door.welcome(share, c)
    }
    door.changed()
  }
  share.asking = {
    conn: c,
    device,
    name: c.name,
    phone: !!c.phone,
    again,
    keyless: m.keeps === false,
    code,
    wrong: 0,
    answer,
    timer: setTimeout(() => {
      share.asking = undefined
      door.drop(c, 'Nobody answered on the other computer.')
      door.changed()
    }, 120000)
  }
  door.send(c, { t: 'wait', r: c.phone ? undefined : c.r, again })
  door.changed()
}
/** The person here typed what the other screen shows. Three times wrong: the link is spent. */
export function typed(share: Share, text: string, drop: Door['drop']) {
  const asking = share.asking
  const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (!asking || asking.right) {
    return
  }
  asking.right = same(plain(text), plain(asking.code))
  if (!asking.right && ++asking.wrong >= 3) {
    clearTimeout(asking.timer)
    share.asking = undefined
    share.phones.delete(asking.device)
    drop(asking.conn, 'The code was typed wrong three times. Ask for a new link.')
  }
}
/** A phone gets its small view when something it draws has changed. */
export function sendPhone(share: Share, c: Conn) {
  if (!c.phone || !c.live || !share.view || c.ws.bufferedAmount > 1048576) {
    return
  }
  const text = JSON.stringify({ t: 'view', view: phoneView(share.view, c.phone.open) })
  if (text !== c.phone.last) {
    c.phone.last = text
    c.ws.send(text)
  }
}
/** The newest view of a shared Director goes to its guests, at most a few times a second. */
export function publishView(share: Share | undefined, view: () => View, open: Map<string, Share>) {
  if (share) {
    share.make = view
    // Going through a board of tens of thousands of agents several times a second, for nobody.
    if (![...share.conns].some((c) => c.live)) {
      share.view = undefined
      share.stale = false
      return
    }
  }
  if (!share || share.timer) {
    if (share) {
      share.stale = true
    }
    return
  }
  share.stale = false
  job('laptop view', () => {
    share.view = view()
    share.conns.forEach((c) => tellView(share, c))
    share.conns.forEach((c) => sendPhone(share, c))
  })
  share.timer = setTimeout(() => {
    share.timer = undefined
    if (share.stale && open.has(share.id)) {
      publishView(share, view, open)
    }
  }, 150)
}
/** A share gets a new link: the old one is gone, and the count of wrong tries starts again. */
export function freshLink(share: Share, confirm: boolean, write: boolean, changed: () => void) {
  share.link = {
    secret: b64(randomBytes(16)),
    made: moment(),
    used: false,
    confirm,
    // A link made while the share is to look only never gives more, whatever is chosen later.
    write: write && share.rights === 'full'
  }
  share.strikes = 0
  // When the link runs out the panel is drawn again without it.
  setTimeout(changed, LINK_LIFE + 500).unref()
}

export function forgetPhones(share: Share) {
  if (share.asking?.phone) {
    clearTimeout(share.asking.timer)
    share.asking = undefined
  }
  share.phones.clear()
}
/** Whatever lets this device back in by itself is gone. */
export function forgetDevice(share: Share, id: string) {
  share.phones.delete(id)
  share.once.delete(id)
  for (const [ticket, { conn }] of share.tickets) {
    if (conn.device === id) {
      share.tickets.delete(ticket)
    }
  }
}
