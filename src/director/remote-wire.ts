import { createHash, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import type { TLSSocket } from 'node:tls'

/** What both computers of a remote session agree on: the link, the frames and their limits. */
export const VERSION = 3
/** No frame from a guest is larger than this, before or after it is let in. */
export const FRAME = 262144
const PART = 150000
/** A guest message sent in parts (a file it attaches) may add up to this. */
export const LARGEST = 30 * 1048576
/** A guest reads frames of the host up to this size. */
export const VIEW_FRAME = 64 * 1048576
export const LINK_LIFE = 10 * 60000

/**
 * What the host says until a guest is in, in this order: nonce, then wait (a new device: the person
 * there decides) or password (a trusted one, also one just trusted), then welcome. `wait` in
 * password: so many seconds must pass first. `wrong`: the last one was not right.
 */
export type HostSays =
  /** commit: the digest of r, which a computer hears only in `wait`. A phone gets neither. */
  | { t: 'nonce'; v: number; nonce: string; commit?: string }
  /** again: a phone that was allowed before makes its code from the nonce. */
  | { t: 'wait'; r?: string; again?: true }
  | { t: 'password'; wait?: number; wrong?: true }
  /** ticket: spares the password after a short break of the line. Kept in memory only, used once. */
  | { t: 'welcome'; rights: 'view' | 'full'; name: string; ticket?: string }
  | { t: 'refused' | 'bye'; reason: string }
/** What a guest answers: hello to nonce, password to password. Anything else closes the line. */
export type GuestSays =
  | {
      t: 'hello'
      v: number
      device: { name: string; key: string }
      proof: string
      fingerprint: string
      /** 32 random bytes of this connection, for the check code. */
      s?: string
      secret?: string
      ticket?: string
      /** false: it has no safe place for its key, so it is not to be trusted. */
      keeps?: false
    }
  | { t: 'password'; text: string }

export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
/** With a relay the two computers meet there: host and port are the relay's, room is the computer's place. */
export type Peer = {
  host: string
  port: number
  share: string
  fingerprint: string
  relay?: string
  room?: string
}
export type Link = Peer & { secret: string }

/**
 * Straight to the computer: director://<host>:<port>/<share id>#<fingerprint>.<secret>
 * Through a relay:          director://<relay>/<room>/<share id>#<fingerprint>.<secret>
 */
export function formatLink(l: Link) {
  const host = l.host.includes(':') ? `[${l.host}]` : l.host
  const way = l.relay ? `${l.relay}/${l.room}` : `${host}:${l.port}`
  return `director://${way}/${l.share}#${l.fingerprint}.${l.secret}`
}
/** The same link for a phone's browser: what follows # never leaves the phone by itself. */
export const phoneLink = (l: Link) => formatLink(l).replace('director:', 'https:')
const shape =
  /^director:\/\/(\[[0-9a-fA-F:.]{2,45}\]|[A-Za-z0-9.-]{1,253})(?::(\d{1,5}))?(?:\/([\w-]{43}))?\/([\w-]{12})#([\w-]{43})\.([\w-]{22})$/
export function parseLink(text: string): Link {
  const m = shape.exec(text.trim())
  const [, name, given, room, share, fingerprint, secret] = m ?? []
  const port = Number(given ?? (room ? 443 : 0))
  if (!m || port < 1 || port > 65535) {
    throw new Error('This is not a Director link. Copy the whole link from the other computer.')
  }
  const relay = given ? `${name}:${port}` : name
  return {
    host: name.replace(/^\[|\]$/g, ''),
    port,
    share,
    fingerprint,
    secret,
    ...(room && { relay, room })
  }
}
function letters(bytes: Uint8Array) {
  const list = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const text = [...bytes.subarray(0, 6)].map((b) => list[b % list.length]).join('')
  return `${text.slice(0, 3)}-${text.slice(3)}`
}
/** A phone's check code: made from its link, a browser cannot ask its TLS connection for one. */
export const linkCode = (l: Pick<Link, 'share' | 'fingerprint' | 'secret'>) =>
  letters(createHash('sha256').update(`code\n${l.share}\n${l.fingerprint}\n${l.secret}`).digest())
/** What only the two ends of this very TLS connection know. */
export const lineKey = (socket: Pick<TLSSocket, 'exportKeyingMaterial'>) =>
  socket.exportKeyingMaterial(32, 'EXPORTER-director-code', Buffer.alloc(0))
/** One end's share in the check code: 32 random bytes, new for each connection. */
export const freshPart = () => b64(randomBytes(32))
function partBytes(part: unknown) {
  const bytes = Buffer.from(typeof part === 'string' ? part : '', 'base64url')
  if (bytes.length !== 32 || b64(bytes) !== part) {
    throw new Error('Invalid message.')
  }
  return bytes
}
export const commitOf = (r: unknown) => b64(createHash('sha256').update(partBytes(r)).digest())
/**
 * The check code of a computer, the same on both ends and another one for anybody in between. The
 * guest shows it, home types it. Home is bound to its part r (by the commit) before it hears s, and
 * shows r only after s: so nobody in between can try out values until two connections show the same.
 */
export const codeOf = (line: Uint8Array, r: unknown, s: unknown) =>
  letters(
    createHash('sha256')
      .update('director-check-code\n')
      .update(line)
      .update(partBytes(r))
      .update(partBytes(s))
      .digest()
  )
export const fingerprintOf = (certificate: Uint8Array) =>
  b64(createHash('sha256').update(certificate).digest())

/** What a device signs to show it holds its key: bound to this connection, share and host. */
const proofText = (nonce: string, share: string, fingerprint: string) =>
  Buffer.from(`director-remote-${VERSION}\n${nonce}\n${share}\n${fingerprint}`)
export const prove = (key: KeyObject, nonce: string, share: string, fingerprint: string) =>
  b64(sign('sha384', proofText(nonce, share, fingerprint), key))
/** A device is known by its public key (P-384); its id is a short digest of that key. */
export function deviceKey(text: unknown) {
  if (typeof text !== 'string' || !/^[\w-]{100,220}$/.test(text)) {
    return
  }
  try {
    const raw = Buffer.from(text, 'base64url')
    const key = createPublicKey({ key: raw, format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'secp384r1') {
      return
    }
    return { id: b64(createHash('sha256').update(raw).digest()).slice(0, 16), key }
  } catch {
    // Not a key: the caller treats it as no device.
  }
  return undefined
}
export function proved(
  key: KeyObject,
  proof: unknown,
  nonce: string,
  share: string,
  fingerprint: string
) {
  if (typeof proof !== 'string' || !/^[\w-]{80,200}$/.test(proof)) {
    return false
  }
  try {
    const signature = Buffer.from(proof, 'base64url')
    return verify('sha384', proofText(nonce, share, fingerprint), key, signature)
  } catch {
    return false
  }
}
export const publicText = (key: KeyObject) =>
  b64(createPublicKey(key).export({ format: 'der', type: 'spki' }))

/** Bytes travel as text inside a frame. */
export function pack(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { $bytes: Buffer.from(value).toString('base64') }
  }
  if (Array.isArray(value)) {
    return value.map(pack)
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pack(v)]))
  }
  return value
}
export function unpack(value: unknown, depth = 0): unknown {
  if (depth > 12) {
    throw new Error('Invalid message.')
  }
  if (Array.isArray(value)) {
    return value.map((v) => unpack(v, depth + 1))
  }
  if (value && typeof value === 'object') {
    const bytes = (value as { $bytes?: unknown }).$bytes
    if (typeof bytes === 'string') {
      return new Uint8Array(Buffer.from(bytes, 'base64'))
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unpack(v, depth + 1)]))
  }
  return value
}
/** One message as the frames that carry it: a large one goes in numbered parts. */
export function frames(message: object) {
  const text = JSON.stringify(message)
  if (text.length * 3 < FRAME && Buffer.byteLength(text) < FRAME) {
    return [text]
  }
  const bytes = Buffer.from(text)
  const list: string[] = []
  for (let at = 0, i = 0; at < bytes.length; at += PART, i++) {
    list.push(
      JSON.stringify({
        t: 'part',
        i,
        last: at + PART >= bytes.length,
        d: bytes.subarray(at, at + PART).toString('base64')
      })
    )
  }
  return list
}
/** Puts the parts of a guest's large message together again, within the limit. */
export function assembler(limit = LARGEST) {
  let parts: Buffer[] = [],
    size = 0
  return (frame: { i?: unknown; last?: unknown; d?: unknown }) => {
    if (frame.i !== parts.length || typeof frame.d !== 'string') {
      parts = []
      size = 0
      throw new Error('Invalid message.')
    }
    const piece = Buffer.from(frame.d, 'base64')
    size += piece.length
    if (size > limit) {
      parts = []
      size = 0
      throw new Error('This is too large to send to the other computer.')
    }
    parts.push(piece)
    if (frame.last !== true) {
      return
    }
    const text = Buffer.concat(parts).toString('utf8')
    parts = []
    size = 0
    return JSON.parse(text) as Record<string, unknown>
  }
}
