import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { WebSocket } from 'ws'
import type { Device } from './remote-store'
import type { Rights } from './remote-rules'
import { VERSION, LINK_LIFE, b64, deviceKey, proved, linkCode, type assembler } from './remote-wire'

export type Conn = {
  ws: WebSocket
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
export type Share = {
  run: string
  id: string
  rights: Rights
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
    code: string
    timer: ReturnType<typeof setTimeout>
    answer: (choice: 'once' | 'always' | 'deny') => void
  }
}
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
const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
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
  if (share.session.get(device.id) === key) {
    return door.welcome(share, c)
  }
  const link = share.link
  if (typeof m.secret !== 'string') {
    const once = share.once.has(device.id)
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
    known?.key === key &&
    known.run === share.run &&
    (known.rights === 'full' || share.rights === 'view')
  if (!link.confirm || trusted) {
    share.session.set(device.id, key)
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
        share.session.set(device.id, key)
        const { run, rights } = share
        door.always[device.id] = { name: c.name, key, added: Date.now(), run, rights }
        try {
          await door.save()
        } catch {
          delete door.always[device.id]
          share.session.delete(device.id)
          door.drop(c, 'This device could not be saved. Try again.')
          door.changed()
          return
        }
      } else {
        share.once.add(device.id)
      }
      door.welcome(share, c)
    }
    door.changed()
  }
  share.asking = {
    conn: c,
    device: device.id,
    name: c.name,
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
/** The newest view of a shared Director goes to its guests, at most a few times a second. */
export function publishView(
  share: Share | undefined,
  view: () => object,
  open: Map<string, Share>
) {
  if (!share || share.timer) {
    if (share) {
      share.stale = true
    }
    return
  }
  share.stale = false
  const text = JSON.stringify({ t: 'view', view: view() })
  if (text !== share.last) {
    share.last = text
    for (const c of share.conns) {
      if (c.live && c.ws.bufferedAmount < 8 * 1048576) {
        c.ws.send(text)
      }
    }
  }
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
