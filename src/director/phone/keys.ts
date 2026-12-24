/** The phone's side of remote-wire.ts, with what a browser has: the same proof and the same code. */
const bytes = (text: string) => new TextEncoder().encode(text)
const b64 = (raw: Uint8Array) =>
  btoa(String.fromCharCode(...raw))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
export type Peer = { share: string; fingerprint: string; secret?: string }

/** The address the phone opened: https://host:port/<share>#<fingerprint>[.<secret>] */
export function readAddress(path: string, hash: string): Peer | undefined {
  const share = /^\/([\w-]{12})$/.exec(path)?.[1]
  const m = /^#([\w-]{43})(?:\.([\w-]{22}))?$/.exec(hash)
  return share && m ? { share, fingerprint: m[1], secret: m[2] } : undefined
}
export async function linkCode(p: Peer) {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  const said = bytes(`code\n${p.share}\n${p.fingerprint}\n${p.secret}`)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', said))
  const text = [...hash.subarray(0, 6)].map((b) => letters[b % letters.length]).join('')
  return `${text.slice(0, 3)}-${text.slice(3)}`
}
const curve = { name: 'ECDSA', namedCurve: 'P-384' }
/** The private half cannot be read out again, not even by this page. */
export const newKey = () => crypto.subtle.generateKey(curve, false, ['sign', 'verify'])

/** One number of a signature as the host reads it: no needless zeros, never negative. */
function whole(part: Uint8Array) {
  let from = 0
  while (from < part.length - 1 && !part[from]) {
    from++
  }
  const body = [...(part[from] & 0x80 ? [0] : []), ...part.subarray(from)]
  return [2, body.length, ...body]
}
export async function hello(key: CryptoKeyPair, peer: Peer, nonce: string, name: string) {
  const said = bytes(`director-remote-3\n${nonce}\n${peer.share}\n${peer.fingerprint}`)
  const sign = { name: 'ECDSA', hash: 'SHA-384' }
  const raw = new Uint8Array(await crypto.subtle.sign(sign, key.privateKey, said))
  const both = [...whole(raw.subarray(0, 48)), ...whole(raw.subarray(48))]
  const known = new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey))
  return {
    t: 'hello',
    v: 3,
    device: { name, key: b64(known) },
    proof: b64(new Uint8Array([0x30, both.length, ...both])),
    fingerprint: peer.fingerprint,
    secret: peer.secret
  }
}
/** The key of this phone, kept for this address; without storage it lasts as long as the page. */
export async function keptKey(): Promise<CryptoKeyPair> {
  const made = await newKey()
  try {
    return await new Promise((done, fail) => {
      const ask = indexedDB.open('director', 1)
      ask.onupgradeneeded = () => ask.result.createObjectStore('keys')
      ask.onerror = () => fail(ask.error)
      ask.onsuccess = () => {
        const work = ask.result.transaction('keys', 'readwrite')
        const keys = work.objectStore('keys')
        const found = keys.get('own')
        let key = made
        found.onsuccess = () => {
          if (found.result) {
            key = found.result
          } else {
            keys.put(made, 'own')
          }
        }
        work.oncomplete = () => done(key)
        work.onabort = () => fail(work.error)
      }
    })
  } catch {
    return made
  }
}
