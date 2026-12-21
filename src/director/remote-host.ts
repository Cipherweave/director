import { randomBytes } from 'node:crypto'
import type { WebSocket } from 'ws'
import type { Command } from './shared'
import { hostStore } from './remote-store'
import { openListener, plainly } from './remote-listen'
import { admit, freshLink, publishView, type Conn, type Share } from './remote-admit'
import { addresses, deviceName, shareState } from './remote-state'
import { cleanCommand, refusal, type Rights } from './remote-rules'
import * as wire from './remote-wire'

type Hooks = {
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
/**
 * The host side of remote control. Nothing listens until a Director is shared; the listener closes
 * with the last share. A guest is let in by `admit`; after that it gets the view and terminal text
 * of that one Director and may send the commands its rights allow.
 */
export function remoteHost(hooks: Hooks) {
  let store: ReturnType<typeof hostStore> | undefined
  let listener: Awaited<ReturnType<typeof openListener>> | undefined
  let address = '',
    fingerprint = '',
    notice = ''
  const shares = new Map<string, Share>()
  const byRun = (run: string) => [...shares.values()].find((s) => s.run === run)
  const pending = new Set<WebSocket>()
  function send(c: Conn, message: object) {
    if (c.ws.readyState === c.ws.OPEN) {
      c.ws.send(JSON.stringify(message))
    }
  }
  function drop(c: Conn, reason: string, kind = 'refused') {
    send(c, { t: kind, reason })
    c.ws.close(1008)
  }
  function end(share: Share, reason: string) {
    shares.delete(share.id)
    clearTimeout(share.timer)
    for (const c of share.conns) {
      drop(c, reason, 'bye')
    }
    hooks.audit(`remote: sharing stopped (${reason})`)
    if (!shares.size) {
      close()
    }
    hooks.changed()
  }
  function close() {
    for (const ws of pending) {
      ws.terminate()
    }
    listener?.close()
    listener = undefined
  }
  function strike(share: Share, c: Conn, what: string) {
    share.strikes++
    hooks.audit(`remote: wrong ${what} from ${c.ip} (${share.strikes} of 5)`)
    drop(c, 'This link is not valid.')
    if (share.strikes >= 5 && shares.has(share.id)) {
      notice = 'Sharing was stopped after 5 wrong tries.'
      end(share, 'Sharing was stopped on the other computer.')
    }
  }
  function welcome(share: Share, c: Conn) {
    c.live = true
    clearTimeout(c.timer)
    hooks.audit(`remote: ${c.name} (${c.device}) connected from ${c.ip}, ${share.rights}`)
    send(c, { t: 'welcome', rights: share.rights, name: deviceName() })
    if (share.last) {
      c.ws.send(share.last)
    }
    hooks.changed()
  }
  async function command(share: Share, c: Conn, m: Record<string, unknown>) {
    const n = m.n
    if (!Number.isSafeInteger(n)) {
      return c.ws.close(1008)
    }
    try {
      if (c.busy >= 64) {
        throw new Error('Too many commands at once.')
      }
      const clean = cleanCommand(wire.unpack(m.c))
      const no = refusal(clean.action, share.rights)
      if (no) {
        const asked = clean.action.replace(/[^\w-]/g, '?').slice(0, 24)
        hooks.audit(`remote: ${c.name} (${c.device}) refused "${asked}"`)
        throw new Error(no)
      }
      if (!c.kinds.has(clean.action)) {
        hooks.audit(`remote: ${c.name} (${c.device}) sent "${clean.action}"`)
      }
      c.kinds.set(clean.action, (c.kinds.get(clean.action) ?? 0) + 1)
      c.sized ||= clean.action === 'size'
      c.busy++
      const value = await hooks
        .run(share.run, clean, c.who, (id, d) => send(c, { t: 'term', id, d }))
        .finally(() => c.busy--)
      send(c, { t: 'reply', n, ok: true, value: wire.pack(value) })
    } catch (e) {
      const error = (e instanceof Error ? e.message : 'Could not complete this step.').slice(0, 300)
      send(c, { t: 'reply', n, ok: false, error })
    }
  }
  function receive(share: Share, c: Conn, text: string) {
    let m: Record<string, unknown>
    try {
      m = JSON.parse(text)
      if (m?.t === 'part' && c.live && share.rights === 'full') {
        const whole = c.put(m)
        if (!whole) {
          return
        }
        m = whole
      }
    } catch {
      return c.ws.close(1008)
    }
    c.seen = Date.now()
    if (!c.live) {
      if (m?.t !== 'hello' || c.asked) {
        return c.ws.close(1008)
      }
      c.asked = true
      return admit(share, c, m, {
        fingerprint,
        always: store!.devices,
        save: store!.save,
        strike,
        welcome,
        drop,
        send,
        changed: hooks.changed
      })
    }
    if (m?.t === 'ping') {
      return send(c, { t: 'pong', n: m.n })
    }
    if (m?.t === 'cmd') {
      return void command(share, c, m)
    }
    c.ws.close(1008)
  }
  function connect(ws: WebSocket, share: Share, ip: string) {
    const c: Conn = {
      ws,
      ip,
      who: `remote:${randomBytes(6).toString('hex')}`,
      nonce: wire.b64(randomBytes(24)),
      name: '',
      live: false,
      busy: 0,
      seen: Date.now(),
      kinds: new Map(),
      put: wire.assembler()
    }
    share.conns.add(c)
    // A connection that does not say who it is within 5 seconds is closed.
    c.timer = setTimeout(() => ws.terminate(), 5000)
    ws.on('message', (data, binary) =>
      binary ? ws.close(1008) : receive(share, c, data.toString())
    )
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearTimeout(c.timer)
      pending.delete(ws)
      share.conns.delete(c)
      if (share.asking?.conn === c) {
        clearTimeout(share.asking.timer)
        share.asking = undefined
      }
      if (c.live) {
        const sent = [...c.kinds].map(([k, n]) => `${k} ${n}`).join(', ')
        hooks.audit(`remote: ${c.name} (${c.device}) disconnected; sent: ${sent || 'nothing'}`)
        hooks.left(c.who, !!c.sized)
      }
      hooks.changed()
    })
    send(c, { t: 'nonce', v: wire.VERSION, nonce: c.nonce })
  }
  /** The key is made or read, then the door opens. What goes wrong is logged as it is and said plainly. */
  async function listen(to: string) {
    const kept = (store ??= await plainly(
      hooks.audit,
      'the key could not be made or read',
      'Sharing could not start: this computer could not save its key.',
      hostStore
    ))
    fingerprint = wire.fingerprintOf(Buffer.from(kept.certificate, 'base64'))
    const sorry = `This computer could not listen on ${to}. Choose another address.`
    listener = await plainly(hooks.audit, `could not listen on ${to}`, sorry, () => open(kept, to))
    address = to
  }
  function open(store: ReturnType<typeof hostStore>, to: string) {
    return openListener(store, to, (path, ip, upgrade) => {
      const share = shares.get(path)
      if (!share || pending.size >= 16) {
        return false
      }
      upgrade((ws) => {
        pending.add(ws)
        connect(ws, share, ip)
      })
      return true
    })
  }
  const idle = setInterval(() => {
    for (const share of shares.values()) {
      for (const c of share.conns) {
        if (c.live && Date.now() - c.seen > 30000) {
          c.ws.terminate()
        }
      }
    }
  }, 5000)
  idle.unref()
  const newLink = (share: Share, confirm: boolean) => freshLink(share, confirm, hooks.changed)
  /** What the person at this computer does with a share. Only this computer's own window sends these. */
  async function act(c: Command, run: string) {
    const share = byRun(run)
    if (c.action === 'shareStart' && !share) {
      const to = c.text ?? ''
      if (!addresses().some((a) => a.address === to)) {
        throw new Error('Choose one of this computer’s addresses.')
      }
      if (listener && to !== address) {
        throw new Error('Stop the other share first to use a different address.')
      }
      if (!listener) {
        await listen(to)
      }
      const made: Share = {
        run,
        id: wire.b64(randomBytes(9)),
        rights: c.name === 'view' ? 'view' : 'full',
        session: new Map(),
        once: new Set(),
        strikes: 0,
        conns: new Set()
      }
      newLink(made, !c.force)
      shares.set(made.id, made)
      notice = ''
      hooks.audit(`remote: sharing started on ${address}:${listener?.port}, ${made.rights}`)
    } else if (!share) {
      return
    } else if (c.action === 'shareLink') {
      newLink(share, !c.force)
    } else if (c.action === 'shareRights') {
      const rights: Rights = c.text === 'view' ? 'view' : 'full'
      share.rights = rights
      share.conns.forEach((x) => x.live && send(x, { t: 'rights', rights }))
      hooks.audit(`remote: rights changed to ${rights}`)
    } else if (c.action === 'shareStop') {
      end(share, 'Sharing was stopped on the other computer.')
    } else if (c.action === 'shareAnswer') {
      const asking = share.asking?.device === c.id ? share.asking : undefined
      await asking?.answer(c.text === 'always' ? 'always' : c.text === 'once' ? 'once' : 'deny')
    } else if (c.action === 'shareRemove' && c.id) {
      delete store!.devices[c.id]
      for (const s of shares.values()) {
        s.session.delete(c.id)
        s.once.delete(c.id)
        s.conns.forEach((x) => x.device === c.id && drop(x, 'This device was removed.', 'bye'))
      }
      await store!.save()
      hooks.audit(`remote: device ${c.id.slice(0, 16)} removed`)
    }
    hooks.changed()
  }
  const publish = (run: string, view: () => object) => publishView(byRun(run), view, shares)
  return {
    act,
    publish,
    runs: () => [...shares.values()].map((s) => s.run),
    end: (run: string) => {
      const share = byRun(run)
      if (share) {
        end(share, 'That Director was closed on the other computer.')
      }
    },
    state: (run: string) =>
      shareState(byRun(run), [...shares.values()], store?.devices ?? {}, {
        address,
        port: listener?.port ?? 0,
        fingerprint,
        notice
      }),
    /** Cuts every socket as a network break would; the share stays on. */
    cut: () => pending.forEach((ws) => ws.terminate()),
    stop() {
      clearInterval(idle)
      shares.forEach((share) => end(share, 'The other computer closed Director.'))
    }
  }
}
