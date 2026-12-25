import { connect as tlsConnect, type ConnectionOptions } from 'node:tls'
import type { KeyObject } from 'node:crypto'
import WebSocket from 'ws'
import type { Command, View } from './shared'
import { theirView, type Rights } from './remote-rules'
import { relayGuest, relayUrl } from './relay-line'
import { LARGEST, VALUES, remoteView, unpackView, valuesIn } from './remote-view'
import * as wire from './remote-wire'

export type RemoteInfo = {
  name: string
  address: string
  state: 'connecting' | 'waiting' | 'password' | 'live' | 'lost' | 'ended'
  /** It was connected before: a break now is a lost connection, not a first try. */
  reached: boolean
  /** Its state came over this very line. Before that nothing is known of it, or only what was. */
  fresh?: boolean
  /** When this try to get there began. */
  since: number
  reason?: string
  rights: Rights
  latency?: number
  code?: string
  /** While a password is asked: the last one was wrong, one is being checked, the next may go at. */
  wrong?: boolean
  checking?: boolean
  waitUntil?: number
  /** This computer was never connected to it before. */
  first?: boolean
  /** It waited for the code, as a home computer does with a new device. */
  coded?: boolean
  /** It let this computer in after a password typed here. */
  admitted?: boolean
}
type Events = {
  view: (view: View) => void
  term: (id: string, text: string) => void
  changed: (live: boolean) => void
  /** The other computer asks for its password: it trusts this device. */
  trusted?: () => void
}
const waits = [1000, 2000, 4000, 8000, 15000]
/** A break this short, with the program still running, is the same connection. */
const SAME = 2 * 60000
const CHANGED = 'The password was changed.'
/** So many milliseconds of a minute its messages may take. A change in 11,774 agents takes three. */
const A_MINUTE = 12000
/**
 * This computer's connection to a shared Director. Before a single byte is sent the certificate
 * of the other side must have the fingerprint of the link; then the device signs the number the
 * host sent and, the first time, adds the link's secret. A lost connection is tried again with
 * growing pauses; a refusal ends it. A trusted device is then asked for the password, which is
 * passed on and not kept. `keeps` is false where this computer cannot keep its key safely: the
 * other computer is told, so that it does not offer to trust it.
 */
export function remoteGuest(
  peer: wire.Peer,
  secret: string | undefined,
  key: KeyObject,
  device: string,
  on: Events,
  keeps = true
) {
  const info: RemoteInfo = {
    name: '',
    // The relay's own address says nothing about the computer behind it.
    address: peer.relay ? 'the other computer' : peer.host,
    state: 'connecting',
    reached: false,
    since: Date.now(),
    rights: 'view'
  }
  // Lets the same program back in after a short break: kept in memory only, new at each welcome.
  let ticket: string | undefined,
    broke = 0
  let answered: ReturnType<typeof setTimeout> | undefined
  let line: Buffer | undefined
  // The two ends' parts of the check code, each used for one connection only.
  let commit: string | undefined
  let part = ''
  let view: ReturnType<typeof remoteView>
  let ws: WebSocket | undefined
  let dialing: ReturnType<typeof tlsConnect> | undefined
  let closed = false,
    turn = 0,
    tries = 0,
    count = 0,
    heard = 0,
    typed = false,
    sent = 0,
    grown = 0,
    size = 0
  // How long its messages held up this program since `since`, over all its lines.
  let busy = 0,
    since = performance.now()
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
    clearTimeout(answered)
    info.checking = undefined
    info.fresh = false
    // What still comes of an earlier try is not for the next one.
    turn++
    dialing?.destroy()
    dialing = undefined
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
    if (info.state === 'live') {
      broke = info.since = Date.now()
    }
    stop()
    info.state = 'lost'
    info.latency = undefined
    again = setTimeout(open, waits[Math.min(tries++, waits.length - 1)])
    on.changed(false)
  }
  function receive(bytes: Buffer) {
    // It may be anybody's computer: what it sends is weighed before it takes this one's memory.
    const values = valuesIn(bytes)
    const m = JSON.parse(bytes.toString())
    heard = Date.now()
    if (m.t === 'nonce') {
      if (m.v !== wire.VERSION || typeof m.nonce !== 'string' || typeof m.commit !== 'string') {
        return finish('Update Director on both computers to the same version.')
      }
      if (commit !== undefined) {
        return lost()
      }
      commit = m.commit
      part = wire.freshPart()
      if (Date.now() - broke > SAME) {
        ticket = undefined
      }
      ws?.send(
        JSON.stringify({
          t: 'hello',
          v: wire.VERSION,
          device: { name: device, key: wire.publicText(key) },
          proof: wire.prove(key, m.nonce, peer.share, peer.fingerprint),
          fingerprint: peer.fingerprint,
          s: part,
          secret,
          ticket,
          keeps: keeps ? undefined : false
        })
      )
    } else if (m.t === 'wait') {
      let code: string | undefined
      try {
        code = commit && commit === wire.commitOf(m.r) ? wire.codeOf(line!, m.r, part) : undefined
      } catch {
        // Not a part at all.
      }
      commit = ''
      if (!code) {
        return finish('The check of this connection failed. Do not go on; ask for a new link.')
      }
      info.code = code
      info.coded = true
      info.state = 'waiting'
      on.changed(false)
    } else if (m.t === 'password') {
      // Also on a live connection: after an hour without input, or a day.
      clearInterval(beat)
      // The link is spent, and a ticket that did not do is gone.
      secret = ticket = undefined
      clearTimeout(answered)
      const wait = Math.min(Number(m.wait) || 0, 86400)
      typed = false
      Object.assign(info, { state: 'password', code: undefined, checking: false })
      info.wrong = m.wrong === true
      info.waitUntil = wait > 0 ? Date.now() + wait * 1000 : undefined
      on.trusted?.()
      on.changed(false)
    } else if (m.t === 'welcome') {
      // Only a password the person typed and that was taken makes a computer known, never its word alone.
      info.admitted ||= typed
      // The link is spent: from now on this device is known by its key.
      secret = undefined
      tries = 0
      clearTimeout(answered)
      if (info.state === 'password' || info.state === 'waiting') {
        info.since = Date.now()
      }
      Object.assign(info, { state: 'live', reached: true, reason: undefined, code: undefined })
      Object.assign(info, { wrong: undefined, checking: undefined, waitUntil: undefined })
      ticket = typeof m.ticket === 'string' && m.ticket.length <= 200 ? m.ticket : undefined
      info.rights = m.rights === 'full' ? 'full' : 'view'
      info.name = String(m.name ?? '').slice(0, 40)
      clearInterval(beat)
      beat = setInterval(() => {
        // A host that went silent (asleep, unplugged) is a lost connection, even if nothing said so.
        if (Date.now() - heard > 16000) {
          return lost()
        }
        pings.set(++count, Date.now())
        ws?.send(JSON.stringify({ t: 'ping', n: count }))
      }, 5000)
      on.changed(true)
    } else if (m.t === 'bye' && m.reason === CHANGED) {
      // Still trusted: connect again, to be asked for the new one.
      ticket = undefined
      broke = 0
      info.reason = CHANGED
      lost()
    } else if (m.t === 'refused' || m.t === 'bye') {
      finish(String(m.reason ?? 'The other computer closed the connection.').slice(0, 200))
    } else if (m.t === 'rights') {
      info.rights = m.rights === 'full' ? 'full' : 'view'
      on.changed(false)
    } else if (m.t === 'view') {
      // What is added to a view counts together: after so much it comes whole again, on a new line.
      if (!Number.isSafeInteger(m.from) || !Number.isSafeInteger(m.sent) || m.sent <= sent) {
        return lost()
      }
      sent = m.sent
      const whole = m.from === 0
      grown = whole ? values : grown + values
      size = whole ? bytes.length : size + bytes.length
      if (grown > VALUES || size > LARGEST) {
        return lost()
      }
      view(m)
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
    if (!peer.relay || !peer.room) {
      return through({ host: peer.host, port: peer.port })
    }
    const mine = turn
    // The relay only passes bytes on: the same TLS connection as always runs inside.
    relayGuest({ url: relayUrl(peer.relay), room: peer.room }).then(
      (pipe) => {
        if (closed || mine !== turn) {
          pipe.destroy()
        } else {
          through({ socket: pipe })
        }
      },
      () => mine === turn && lost()
    )
  }
  function through(way: ConnectionOptions) {
    const socket = tlsConnect({
      ...way,
      minVersion: 'TLSv1.3',
      // The certificate is its own authority: it is checked against the link's fingerprint below.
      rejectUnauthorized: false
    })
    dialing = socket
    const mine = turn
    let over = false
    const failed = () => {
      if (!over && mine === turn) {
        over = true
        lost()
      }
    }
    socket.setTimeout(10000, () => socket.destroy())
    socket.on('error', failed)
    socket.once('close', failed)
    socket.once('secureConnect', () => {
      over = true
      const certificate = socket.getPeerX509Certificate()?.raw
      if (!certificate || wire.fingerprintOf(certificate) !== peer.fingerprint) {
        socket.destroy()
        return finish('This is not the computer the link was made on. Nothing was sent to it.')
      }
      socket.setTimeout(0)
      line = wire.lineKey(socket)
      commit = info.code = undefined
      const host = peer.host.includes(':') ? `[${peer.host}]` : peer.host
      ws = new WebSocket(`ws://${host}:${peer.port}/${peer.share}`, {
        createConnection: () => socket,
        maxPayload: wire.VIEW_FRAME,
        handshakeTimeout: 10000
      })
      sent = 0
      typed = false
      view = remoteView((v) => {
        const theirs = theirView(v)
        info.fresh = true
        on.view(theirs)
      }, lost)
      ws.on('message', (data, binary) => {
        const at = performance.now()
        if (at - since > 60000) {
          busy = 0
          since = at
        }
        if (busy > A_MINUTE || (binary && info.state !== 'live')) {
          return lost()
        }
        try {
          receive(binary ? unpackView(data as Buffer) : (data as Buffer))
        } catch {
          lost()
        } finally {
          busy += performance.now() - at
        }
      })
      ws.on('error', lost)
      ws.on('close', lost)
    })
  }
  open()
  return {
    info,
    /** Passes the typed password on, once. The bytes are wiped; the text made of them cannot be. */
    password(bytes: Uint8Array) {
      try {
        if (info.state !== 'password' || info.checking || ws?.readyState !== WebSocket.OPEN) {
          throw new Error('No password is asked for right now.')
        }
        if (info.waitUntil && Date.now() < info.waitUntil) {
          throw new Error('Wait until the next try is allowed.')
        }
        if (!bytes.length || bytes.length > 1024) {
          throw new Error('Type the password of the other computer.')
        }
        const text = Buffer.from(bytes).toString('utf8')
        ws.send(JSON.stringify({ t: 'password', text }))
        info.checking = true
        typed = true
        // No heartbeat runs yet: a line that died meanwhile is noticed here.
        answered = setTimeout(lost, 20000)
        on.changed(false)
      } finally {
        bytes.fill(0)
      }
    },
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
    /** The person does not want to wait for the next try, or it had ended. */
    retry() {
      const asks = info.state === 'waiting' || info.state === 'password'
      if (asks || (info.state === 'live' && info.fresh)) {
        return
      }
      // Its ticket is still good: no second password.
      if (info.state === 'live') {
        broke = Date.now()
      }
      stop()
      closed = false
      tries = 0
      Object.assign(info, { state: 'connecting', reason: undefined, latency: undefined })
      info.since = Date.now()
      open()
      on.changed(false)
    },
    close() {
      closed = true
      stop()
    }
  }
}
