import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { Device } from './remote-store'
import type { Rights } from './remote-rules'
import type { Command, View } from './shared'
import { phoneView } from './phone-view'
import { VERSION, LINK_LIFE, b64, deviceKey, proved, linkCode, assembler } from './remote-wire'

/** What the host needs of a connection: a computer's WebSocket, or a phone's line. */
export type Line = {
  readonly OPEN: number
  readonly readyState: number
  readonly bufferedAmount: number
  send: (text: string) => void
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
  ip: string
  who: string
  nonce: string
  name: string
  device?: string
  live: boolean
  asked?: boolean
  sized?: boolean
  busy: number
  seen: number
  kinds: Map<string, number>
  put: ReturnType<typeof assembler>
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
  left: (who: string, sized: boolean) => void
  audit: (line: string) => void
}
export const newConn = (ws: Line, ip: string, phone: boolean): Conn => ({
  ws,
  phone: phone ? {} : undefined,
  ip,
  who: `remote:${randomBytes(6).toString('hex')}`,
  nonce: b64(randomBytes(24)),
  name: '',
  live: false,
  busy: 0,
  seen: Date.now(),
  kinds: new Map(),
  put: assembler()
})
export type Share = {
  run: string
  id: string
  rights: Rights
  /** The person asked for a phone to be let in: only then does the page for it exist. */
  phone?: boolean
  view?: View
  /** The one link that lets a new device in: used once, gone after ten minutes. */
  link?: { secret: string; expires: number; used: boolean; confirm: boolean }
  /** Devices that may come back by themselves while this share is on: device id to its key. */
  session: Map<string, string>
  /** Devices that were let in for one connection: told so when they come back. */
  once: Set<string>
  strikes: number
  conns: Set<Conn>
  last?: string
  stale?: boolean
  timer?: ReturnType<typeof setTimeout>
  asking?: {
    conn: Conn
    device: string
    name: string
    phone?: boolean
    code: string
    timer: ReturnType<typeof setTimeout>
    answer: (choice: 'once' | 'always' | 'deny') => void
  }
}
export const sessionDevice = (c: Conn) => `${c.phone ? 'phone:' : ''}${c.device}`

type Door = {
  fingerprint: string
  always: Record<string, Device>
  save: () => void | Promise<void>
  strike: (share: Share, c: Conn, what: string) => void
  welcome: (share: Share, c: Conn) => void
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
/**
 * Decides whether a connection may control this Director. It must hold the key of its device
 * (signed over this connection's own number, so a recording cannot be replayed) and either be a
 * device already allowed, or bring the one time secret of an unused, unexpired link; a new device
 * then also waits for the click on this computer, unless the link was made without it. "Allow
 * once" lasts for that one connection; "Always allow" and a link made without the click let the
 * device come back by itself while sharing is on. A device always allowed is also not asked about
 * again when it brings a later link for the same Director with the same or lesser rights.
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
  c.name = cleanName((m.device as { name?: unknown }).name)
  // Its key alone lets a device back in only where it was let in during this very share.
  if (share.session.get(sessionDevice(c)) === key) {
    return door.welcome(share, c)
  }
  const link = share.link
  if (typeof m.secret !== 'string') {
    const once = share.once.has(sessionDevice(c))
    return door.drop(
      c,
      `This device ${once ? 'was allowed once' : 'is not allowed'}. Ask for a new link.`
    )
  }
  if (!link || !same(m.secret, link.secret)) {
    return door.strike(share, c, 'secret')
  }
  if (link.used) {
    return door.drop(c, 'This link was already used. Ask for a new link.')
  }
  if (link.expires < Date.now()) {
    return door.drop(c, 'This link has expired. Ask for a new link.')
  }
  if (share.asking) {
    return door.drop(c, 'The other computer is answering another request. Try again.')
  }
  link.used = true
  // "Always allow" spares the click, never the link: and only for the Director it was given on,
  // with rights no greater than the ones it was given.
  const known = door.always[device.id]
  const trusted =
    !c.phone &&
    known?.key === key &&
    known.run === share.run &&
    (known.rights === 'full' || share.rights === 'view')
  if (!link.confirm || trusted) {
    share.session.set(sessionDevice(c), key)
    return door.welcome(share, c)
  }
  const code = linkCode({ share: share.id, fingerprint: door.fingerprint, secret: link.secret })
  clearTimeout(c.timer)
  const answer = async (choice: 'once' | 'always' | 'deny') => {
    clearTimeout(share.asking?.timer)
    share.asking = undefined
    if (choice === 'deny') {
      door.drop(c, 'Refused on the other computer.')
    } else {
      // Once is this one connection. Always is remembered: it may come back while sharing is on.
      if (choice === 'always') {
        share.session.set(sessionDevice(c), key)
      }
      // A phone's key belongs to this share's own address: there is nothing to remember it for.
      if (choice === 'always' && !c.phone) {
        const { run, rights } = share
        door.always[device.id] = { name: c.name, key, added: Date.now(), run, rights }
        try {
          await door.save()
        } catch {
          delete door.always[device.id]
          share.session.delete(sessionDevice(c))
          door.drop(c, 'This device could not be saved. Try again.')
          door.changed()
          return
        }
      } else if (choice === 'once') {
        share.once.add(sessionDevice(c))
      }
      door.welcome(share, c)
    }
    door.changed()
  }
  share.asking = {
    conn: c,
    device: device.id,
    name: c.name,
    phone: !!c.phone,
    code,
    answer,
    timer: setTimeout(() => {
      share.asking = undefined
      door.drop(c, 'Nobody answered on the other computer.')
      door.changed()
    }, 120000)
  }
  door.send(c, { t: 'wait' })
  door.changed()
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
  if (!share || share.timer) {
    if (share) {
      share.stale = true
    }
    return
  }
  share.stale = false
  share.view = view()
  const text = JSON.stringify({ t: 'view', view: share.view })
  if (text !== share.last) {
    share.last = text
    for (const c of share.conns) {
      if (!c.phone && c.live && c.ws.bufferedAmount < 8 * 1048576) {
        c.ws.send(text)
      }
    }
  }
  share.conns.forEach((c) => sendPhone(share, c))
  share.timer = setTimeout(() => {
    share.timer = undefined
    if (share.stale && open.has(share.id)) {
      publishView(share, view, open)
    }
  }, 150)
}
/** A share gets a new link: the old one is gone, and the count of wrong tries starts again. */
export function freshLink(share: Share, confirm: boolean, changed: () => void) {
  share.link = {
    secret: b64(randomBytes(16)),
    expires: Date.now() + LINK_LIFE,
    used: false,
    confirm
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
  for (const id of share.session.keys()) {
    if (id.startsWith('phone:')) {
      share.session.delete(id)
    }
  }
}
export function forgetDevice(share: Share, id: string) {
  for (const key of [id, `phone:${id}`]) {
    share.session.delete(key)
    share.once.delete(key)
  }
}
