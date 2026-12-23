import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'

/** What both computers of a remote session agree on: the link, the frames and their limits. */
export const VERSION = 1
/** No frame from a guest is larger than this, before or after it is let in. */
export const FRAME = 262144
const PART = 150000
/** A guest message sent in parts (a file it attaches) may add up to this. */
export const LARGEST = 30 * 1048576
/** A guest reads frames of the host up to this size. */
export const VIEW_FRAME = 64 * 1048576
export const LINK_LIFE = 10 * 60000

export const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
export type Peer = { host: string; port: number; share: string; fingerprint: string }
export type Link = Peer & { secret: string }

/** director://<host>:<port>/<share id>#<fingerprint>.<secret> */
export function formatLink(l: Link) {
  const host = l.host.includes(':') ? `[${l.host}]` : l.host
  return `director://${host}:${l.port}/${l.share}#${l.fingerprint}.${l.secret}`
}
/** The same link for a phone's browser: what follows # never leaves the phone by itself. */
export const phoneLink = (l: Link) => formatLink(l).replace('director:', 'https:')
const shape =
  /^director:\/\/(\[[0-9a-fA-F:.]{2,45}\]|[A-Za-z0-9.-]{1,253}):(\d{1,5})\/([\w-]{12})#([\w-]{43})\.([\w-]{22})$/
export function parseLink(text: string): Link {
  const m = shape.exec(text.trim())
  const port = Number(m?.[2])
  if (!m || port < 1 || port > 65535) {
    throw new Error('This is not a Director link. Copy the whole link from the other computer.')
  }
  return {
    host: m[1].replace(/^\[|\]$/g, ''),
    port,
    share: m[3],
    fingerprint: m[4],
    secret: m[5]
  }
}
/** The check word both screens show for one link, so a request can be matched to it by eye. */
export function linkCode(l: Pick<Link, 'share' | 'fingerprint' | 'secret'>) {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const hash = createHash('sha256').update(`code\n${l.share}\n${l.fingerprint}\n${l.secret}`)
  const text = [...hash.digest().subarray(0, 6)].map((b) => letters[b % letters.length]).join('')
  return `${text.slice(0, 3)}-${text.slice(3)}`
}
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
