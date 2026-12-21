import { generateKeyPairSync, randomBytes, sign, createPrivateKey } from 'node:crypto'

/** The host's own certificate: made here, signed by its own key, known to a guest by its fingerprint. */
function tlv(tag: number, ...parts: Uint8Array[]) {
  const body = Buffer.concat(parts)
  const n = body.length
  const size = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255]
  return Buffer.concat([Buffer.from([tag, ...size]), body])
}
const hex = (text: string) => Buffer.from(text, 'hex')
const time = (at: number) =>
  tlv(
    0x17,
    Buffer.from(
      `${new Date(at)
        .toISOString()
        .replace(/[-:T]|\.\d+/g, '')
        .slice(2, 14)}Z`
    )
  )
export function selfSigned(now = Date.now()) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
  const algorithm = tlv(0x30, hex('06082a8648ce3d040303'))
  const name = tlv(
    0x30,
    tlv(0x31, tlv(0x30, hex('0603550403'), tlv(0x0c, Buffer.from('Director'))))
  )
  const serial = randomBytes(16)
  serial[0] = (serial[0] & 0x7f) | 0x40
  const body = tlv(
    0x30,
    tlv(0xa0, hex('020102')),
    tlv(0x02, serial),
    algorithm,
    name,
    tlv(0x30, time(now - 86400000), time(now + 20 * 365 * 86400000)),
    name,
    publicKey.export({ format: 'der', type: 'spki' })
  )
  const signature = sign('sha384', body, privateKey)
  const certificate = tlv(0x30, body, algorithm, tlv(0x03, Buffer.from([0]), signature))
  return {
    certificate: certificate.toString('base64'),
    key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  }
}
export function pem(certificate: string) {
  return `-----BEGIN CERTIFICATE-----\n${certificate.match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`
}
export function usableKey(key: unknown) {
  try {
    return typeof key === 'string' && !!createPrivateKey(key)
  } catch {
    return false
  }
}
