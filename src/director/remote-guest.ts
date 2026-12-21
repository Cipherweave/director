import { connect as tlsConnect } from 'node:tls'
import type { KeyObject } from 'node:crypto'
import WebSocket from 'ws'
import type { Command, View } from './shared'
import type { Rights } from './remote-rules'
import * as wire from './remote-wire'

export type RemoteInfo = {
  name: string
  address: string
  state: 'connecting' | 'waiting' | 'live' | 'lost' | 'ended'
  /** It was connected before: a break now is a lost connection, not a first try. */
  reached: boolean
  reason?: string
  rights: Rights
  latency?: number
  code?: string
}
type Events = {
  view: (view: View) => void
  term: (id: string, text: string) => void
  changed: (live: boolean) => void
}
const waits = [1000, 2000, 4000, 8000, 15000]
/**
 * This computer's connection to a shared Director. Before a single byte is sent the certificate
 * of the other side must have the fingerprint of the link; then the device signs the number the
 * host sent and, the first time, adds the link's secret. A lost connection is tried again with
 * growing pauses; a refusal ends it.
 */
export function remoteGuest(
  peer: wire.Peer,
  secret: string | undefined,
  key: KeyObject,
  device: string,
  on: Events
) {
  const info: RemoteInfo = {
    name: '',
    address: peer.host,
    state: 'connecting',
    reached: false,
    rights: 'view',
    code: secret ? wire.linkCode({ ...peer, secret }) : undefined
  }
  let ws: WebSocket | undefined
  let closed = false,
    tries = 0,
    count = 0,
    heard = 0
  let again: ReturnType<typeof setTimeout> | undefined
  let beat: ReturnType<typeof setInterval> | undefined
  const pings = new Map<number, number>()
  const replies = new Map<
    number,
    { done: (v: unknown) => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >()
  function finish(reason: string) {
    closed = true
    info.state = 'ended'
    info.reason = reason
    stop()
    on.changed(false)
  }
  function stop() {
    clearInterval(beat)
    clearTimeout(again)
    ws?.removeAllListeners()
    ws?.on('error', () => undefined)
    ws?.terminate()
    ws = undefined
    for (const r of replies.values()) {
      clearTimeout(r.timer)
      r.fail(new Error('Connection lost.'))
    }
    replies.clear()
    pings.clear()
  }
  function lost() {
    if (closed) {
      return
    }
    stop()
    info.state = 'lost'
    info.latency = undefined
    again = setTimeout(open, waits[Math.min(tries++, waits.length - 1)])
    on.changed(false)
  }
  function receive(text: string) {
    const m = JSON.parse(text)
    heard = Date.now()
    if (m.t === 'nonce') {
      if (m.v !== wire.VERSION || typeof m.nonce !== 'string') {
        return finish('Update Director on both computers to the same version.')
      }
      ws?.send(
        JSON.stringify({
          t: 'hello',
          v: wire.VERSION,
          device: { name: device, key: wire.publicText(key) },
          proof: wire.prove(key, m.nonce, peer.share, peer.fingerprint),
          fingerprint: peer.fingerprint,
          secret
        })
      )
    } else if (m.t === 'wait') {
      info.state = 'waiting'
      on.changed(false)
    } else if (m.t === 'welcome') {
      // The link is spent: from now on this device is known by its key.
      secret = undefined
      tries = 0
      Object.assign(info, { state: 'live', reached: true, reason: undefined, code: undefined })
      info.rights = m.rights === 'full' ? 'full' : 'view'
      info.name = String(m.name ?? '').slice(0, 40)
      beat = setInterval(() => {
        // A host that went silent (asleep, unplugged) is a lost connection, even if nothing said so.
        if (Date.now() - heard > 16000) {
          return lost()
        }
        pings.set(++count, Date.now())
        ws?.send(JSON.stringify({ t: 'ping', n: count }))
      }, 5000)
      on.changed(true)
    } else if (m.t === 'refused' || m.t === 'bye') {
      finish(String(m.reason ?? 'The other computer closed the connection.').slice(0, 200))
    } else if (m.t === 'rights') {
      info.rights = m.rights === 'full' ? 'full' : 'view'
      on.changed(false)
    } else if (m.t === 'view' && m.view?.board) {
      on.view(m.view)
    } else if (m.t === 'term' && typeof m.id === 'string' && typeof m.d === 'string') {
      on.term(m.id, m.d)
    } else if (m.t === 'pong') {
      const at = pings.get(m.n)
      pings.delete(m.n)
      if (at) {
        info.latency = Date.now() - at
        on.changed(false)
      }
    } else if (m.t === 'reply') {
      const r = replies.get(m.n)
      replies.delete(m.n)
      clearTimeout(r?.timer)
      if (m.ok) {
        r?.done(wire.unpack(m.value))
      } else {
        r?.fail(new Error(String(m.error ?? 'Could not complete this step.')))
      }
    }
  }
  function open() {
    if (closed) {
      return
    }
    const socket = tlsConnect({
      host: peer.host,
      port: peer.port,
      minVersion: 'TLSv1.3',
      // The certificate is its own authority: it is checked against the link's fingerprint below.
      rejectUnauthorized: false
    })
    socket.setTimeout(10000, () => socket.destroy())
    socket.once('error', lost)
    socket.once('secureConnect', () => {
      const certificate = socket.getPeerX509Certificate()?.raw
      if (!certificate || wire.fingerprintOf(certificate) !== peer.fingerprint) {
        socket.destroy()
        return finish('This is not the computer the link was made on. Nothing was sent to it.')
      }
      socket.setTimeout(0)
      socket.removeListener('error', lost)
      const host = peer.host.includes(':') ? `[${peer.host}]` : peer.host
      ws = new WebSocket(`ws://${host}:${peer.port}/${peer.share}`, {
        createConnection: () => socket,
        maxPayload: wire.VIEW_FRAME,
        handshakeTimeout: 10000
      })
      ws.on('message', (data) => {
        try {
          receive(data.toString())
        } catch {
          lost()
        }
      })
      ws.on('error', lost)
      ws.on('close', lost)
    })
  }
  open()
  return {
    info,
    send(c: Command) {
      const socket = ws
      if (info.state !== 'live' || !socket) {
        return Promise.reject(new Error(info.reason ?? 'Connection lost. Reconnecting…'))
      }
      const n = ++count
      return new Promise<unknown>((done, fail) => {
        const timer = setTimeout(() => {
          replies.delete(n)
          fail(new Error('The other computer did not answer.'))
        }, 120000)
        replies.set(n, { done, fail, timer })
        for (const frame of wire.frames({ t: 'cmd', n, c: wire.pack(c) })) {
          socket.send(frame)
        }
      })
    },
    close() {
      closed = true
      stop()
    }
  }
}
