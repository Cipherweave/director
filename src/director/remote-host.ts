import { createPrivateKey, randomBytes } from 'node:crypto'
import type { Command, View } from './shared'
import { hostStore, openKey, type Safe } from './remote-store'
import { trustStore } from './remote-trust'
import { openListener, openRelay, plainly, type Caller } from './remote-listen'
import { relayRoom, type RelayState } from './relay-line'
import {
  SAME,
  UNUSED,
  admit,
  freshLink,
  publishView,
  sendPhone,
  moment,
  newConn,
  past,
  forgetPhones,
  forgetDevice,
  rightsOf,
  typed,
  type Choice,
  type Conn,
  type Hooks,
  type Line,
  type Share
} from './remote-admit'
import { tellView } from './remote-view'
import { phoneDoor } from './remote-phone'
import { RELAY, addresses, deviceName, shareState, disconnected } from './remote-state'
import { cleanCommand, refusal, type Rights } from './remote-rules'
import { terminalReply } from './terminal-dialog'
import * as wire from './remote-wire'

const DAY = 24 * 3600000
/** So much may wait for one that does not read: more would fill the memory of this computer. */
const UNREAD = 32 * 1048576
const REMOVED = 'This device was removed.'
/** What a window sends by itself: no sign that somebody sits there. */
const UNASKED = 'sample breakdown limits models size warm attach'.split(' ')
/**
 * The host side of remote control. Nothing listens until a Director is shared; the listener closes
 * with the last share. Shared through the relay it waits there, and no port is opened. A guest is
 * let in by `admit`; after that it gets the view and terminal text of that one Director and may send
 * the commands its rights allow. After an hour without input, and after a day, a trusted device is
 * asked for the password again, and one that was let in once needs a new link.
 */
export function remoteHost(hooks: Hooks, safe?: Safe, relay = () => '') {
  const trust = trustStore()
  let store: ReturnType<typeof hostStore> | undefined
  let readable = openKey()
  let listener: Awaited<ReturnType<typeof openListener>> | undefined
  let address = '',
    fingerprint = '',
    notice = '',
    room = '',
    through = ''
  let stopped = false
  let reach: RelayState | undefined
  const shares = new Map<string, Share>()
  const byRun = (run: string) => [...shares.values()].find((s) => s.run === run)
  /** Every open line, and those that count: whoever comes through the relay is counted there. */
  const pending = new Set<Line>()
  const counted = new Set<Line>()
  function send(c: Conn, message: object) {
    if (c.ws.readyState !== c.ws.OPEN) {
      return
    }
    if (c.ws.bufferedAmount > UNREAD) {
      hooks.audit(`remote: ${c.name} (${c.device}) takes nothing any more: its line was cut`)
      return c.ws.terminate()
    }
    c.ws.send(JSON.stringify(message))
  }
  /** receive() takes nothing more from here on; a caller that does not answer is cut. */
  function shut(ws: Line, code: number) {
    ws.close(code)
    setTimeout(() => ws.terminate(), 1000).unref()
  }
  function drop(c: Conn, reason: string, kind = 'refused') {
    forgetTicket(c)
    send(c, { t: kind, reason })
    shut(c.ws, 1008)
  }
  const forgetTicket = (c: Conn) => shares.forEach((s) => s.tickets.delete(c.ticket ?? ''))
  /**
   * Ends for good, unless the program closes: then it may be shared again at the next start. It has
   * ended at once; what is given back says whether that is saved.
   */
  function end(share: Share, reason: string, closing = false) {
    shares.delete(share.id)
    const saved = closing ? Promise.resolve() : keep(share, false)
    saved.catch(() => hooks.audit('remote: the end of sharing could not be saved'))
    clearTimeout(share.timer)
    for (const c of share.conns) {
      drop(c, reason, 'bye')
    }
    hooks.audit(`remote: sharing stopped (${reason})`)
    if (!shares.size) {
      close()
    }
    hooks.changed()
    return saved
  }
  function close() {
    for (const ws of pending) {
      ws.terminate()
    }
    listener?.close()
    listener = undefined
    reach = undefined
  }
  const keep = (share: Share, on = true) =>
    trust.keep(share.run, { id: share.id, rights: share.rights, address, on, port: listener?.port })
  function strike(share: Share, c: Conn, what: string) {
    // Through a relay anybody may knock: that never ends the sharing of the others.
    share.strikes += c.caller ? 0 : 1
    const which = c.caller ? 'through the relay' : `(${share.strikes} of 5)`
    hooks.audit(`remote: wrong ${what} from ${c.ip} ${which}`)
    drop(c, 'This link is not valid.')
    if (share.strikes >= 5 && shares.has(share.id)) {
      notice = 'Sharing was stopped after 5 wrong tries.'
      end(share, 'Sharing was stopped on the other computer.')
    }
  }
  /** It showed what it is: nobody else at the relay can push it out any more. */
  function wanted(c: Conn) {
    if (c.caller) {
      c.caller.known = true
    }
  }
  /** A trusted device may send one password now; it hears how long to wait first. */
  function ask(c: Conn, wrong?: true) {
    // Only a device that proved its key and is trusted gets here.
    wanted(c)
    clearTimeout(c.timer)
    c.timer = setTimeout(() => shut(c.ws, 1000), 600000)
    c.password = true
    send(c, { t: 'password', wait: trust.wait(c.device) || undefined, wrong })
  }
  async function password(share: Share, c: Conn, text: string) {
    c.password = false
    const answer = await trust.check(c.device!, c.key!, text).catch(() => 'failed' as const)
    if (c.ws.readyState !== c.ws.OPEN || !shares.has(share.id)) {
      return hooks.changed()
    }
    if (answer === 'right') {
      const known = trust.find(c.device, c.key)
      c.trusted = true
      c.write = !!known?.write
      c.name = known?.name ?? c.name
      return welcome(share, c)
    }
    hooks.audit(`remote: ${c.name} (${c.device}) password: ${answer}`)
    if (answer === 'wrong' || answer === 'wait') {
      ask(c, answer === 'wrong' || undefined)
    } else {
      const failed = 'The password could not be checked. Try again.'
      drop(c, answer === 'gone' ? 'This device is not trusted any more.' : failed)
    }
    hooks.changed()
  }
  /** back: the same connection after a short break. Everything else is a new one, and is told here. */
  function welcome(share: Share, c: Conn, back = false) {
    if (c.ws.readyState !== c.ws.OPEN || !shares.has(share.id)) {
      return
    }
    let twice: true | undefined
    for (const old of c.phone ? [] : share.conns) {
      if (old !== c && old.live && old.device === c.device && old.ws.readyState === c.ws.OPEN) {
        twice = true
        drop(old, 'This device connected a second time. This connection was ended.', 'bye')
      }
    }
    c.live = true
    try {
      share.view ??= share.make?.()
    } catch (error) {
      // It is let in all the same; the next change makes the view again.
      hooks.audit(`remote: the view could not be made: ${error}`)
    }
    wanted(c)
    clearTimeout(c.timer)
    const rights = rightsOf(share, c)
    if (!back) {
      c.since = c.input = moment()
      trust.visit(c.device!, c.name, rights === 'full', twice)
    }
    if (!c.phone) {
      c.ticket = wire.b64(randomBytes(24))
      share.tickets.set(c.ticket, { conn: c })
    }
    hooks.audit(
      `remote: ${c.name} (${c.device}) ${back ? 'came back' : twice ? 'connected a second time' : 'connected'} from ${c.ip}, ${rights}`
    )
    send(c, { t: 'welcome', rights, name: deviceName(), ticket: c.ticket })
    if (c.phone) {
      sendPhone(share, c)
    } else {
      tellView(share, c)
    }
    hooks.changed()
  }
  /** What a terminal says by itself, to a program that asks it. The mouse is somebody's. */
  const answers = ({ action, text }: Command) =>
    action === 'input' && !!text && !text.startsWith('\u001b[<') && terminalReply(text)
  async function command(share: Share, c: Conn, m: Record<string, unknown>) {
    const n = m.n
    if (!Number.isSafeInteger(n)) {
      return shut(c.ws, 1008)
    }
    try {
      if (c.busy >= 64) {
        throw new Error('Too many commands at once.')
      }
      const clean = cleanCommand(wire.unpack(m.c), !!c.phone)
      const no = refusal(clean.action, rightsOf(share, c), !!c.phone)
      if (no) {
        const asked = clean.action.replace(/[^\w-]/g, '?').slice(0, 24)
        hooks.audit(`remote: ${c.name} (${c.device}) refused "${asked}"`)
        throw new Error(no)
      }
      if (!c.kinds.has(clean.action)) {
        hooks.audit(`remote: ${c.name} (${c.device}) sent "${clean.action}"`)
      }
      c.kinds.set(clean.action, (c.kinds.get(clean.action) ?? 0) + 1)
      // A list that is followed by itself has `after`: only opening one is somebody's doing.
      if (!UNASKED.includes(clean.action) && clean.after === undefined && !answers(clean)) {
        c.input = moment()
        const phone = c.phone && share.phones.get(c.device!)
        if (phone) {
          phone.input = c.input
        }
      }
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
    if (c.ws.readyState !== c.ws.OPEN || !shares.has(share.id) || (c.phone && !share.phone)) {
      return
    }
    let m: Record<string, unknown>
    try {
      m = JSON.parse(text)
      if (m?.t === 'part' && c.live && !c.phone && rightsOf(share, c) === 'full') {
        const whole = c.put(m)
        if (!whole) {
          return
        }
        m = whole
      }
    } catch {
      return shut(c.ws, 1008)
    }
    c.seen = moment()
    if (c.password && m?.t === 'password' && typeof m.text === 'string') {
      return void password(share, c, m.text)
    }
    if (!c.live) {
      if (m?.t !== 'hello' || c.asked) {
        return shut(c.ws, 1008)
      }
      c.asked = true
      admit(share, c, m, {
        fingerprint,
        trust,
        strike,
        welcome,
        ask,
        drop,
        send,
        changed: hooks.changed
      })
      return share.asking?.conn === c ? wanted(c) : undefined
    }
    if (m?.t === 'ping') {
      return send(c, { t: 'pong', n: m.n })
    }
    if (m?.t === 'open' && c.phone) {
      c.phone.open = typeof m.id === 'string' ? m.id.slice(0, 80) : undefined
      return sendPhone(share, c)
    }
    if (m?.t === 'cmd') {
      return void command(share, c, m)
    }
    shut(c.ws, 1008)
  }
  function connect(
    ws: Line,
    share: Share,
    ip: string,
    phone = false,
    key?: Uint8Array,
    caller?: Caller
  ) {
    pending.add(ws)
    if (!caller) {
      counted.add(ws)
    }
    const c = newConn(ws, ip, phone, key, caller)
    share.conns.add(c)
    // A connection that does not say who it is within 5 seconds is closed.
    c.timer = setTimeout(() => ws.terminate(), 5000)
    ws.on('message', (data, binary) =>
      binary ? shut(ws, 1008) : receive(share, c, data.toString())
    )
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      pending.delete(ws)
      counted.delete(ws)
      disconnected(share, c, hooks)
      hooks.changed()
    })
    const commit = phone ? undefined : wire.commitOf(c.r)
    send(c, { t: 'nonce', v: wire.VERSION, nonce: c.nonce, commit })
  }
  /** The key is made or read, then the door opens. What goes wrong is logged as it is and said plainly. */
  async function keys() {
    store ??= await plainly(
      hooks.audit,
      'the key could not be made or read',
      'Sharing could not start: this computer could not save its key.',
      () => hostStore(safe)
    )
    readable = openKey()
    return store
  }
  async function listen(to: string, patient: boolean, name: string) {
    const kept = await keys()
    fingerprint = wire.fingerprintOf(Buffer.from(kept.certificate, 'base64'))
    if (to === RELAY) {
      const sorry = `The relay ${name} could not be reached. Try again later.`
      listener = await plainly(hooks.audit, `no way to the relay ${name}`, sorry, () =>
        openRelay(kept, name, enter, relayState, patient)
      )
      room = relayRoom(wire.publicText(createPrivateKey(kept.roomKey)))
      address = to
      through = name
      return
    }
    room = through = ''
    const sorry = `This computer could not listen on ${to}. Choose another address.`
    listener = await plainly(hooks.audit, `could not listen on ${to}`, sorry, () => open(kept, to))
    address = to
  }
  /** One door, opened once: two shares may be started at the same moment, and a relay takes a while. */
  let coming: { to: string; done: Promise<void> } | undefined
  async function door(to: string, patient: boolean, name = relay()) {
    if (to !== (coming?.to ?? (listener ? address : to))) {
      throw new Error('Stop the other share first to use a different address.')
    }
    if (!listener) {
      coming ??= { to, done: listen(to, patient, name).finally(() => (coming = undefined)) }
      await coming.done
    }
    if (stopped) {
      close()
      throw new Error('Director is closing.')
    }
  }
  /**
   * Another room at the relay: whoever once had a link can no longer keep others from this computer
   * there. What is shared through the relay goes on in the new room, for those with a new link.
   */
  async function newAddress() {
    await coming?.done.catch(() => undefined)
    const kept = await keys()
    const sorry = 'The new address could not be saved. Nothing has changed.'
    await plainly(hooks.audit, 'the new address could not be saved', sorry, () => kept.newRoom())
    hooks.audit('remote: this computer has a new address at the relay')
    if (!room || !listener) {
      return
    }
    for (const share of shares.values()) {
      share.link = undefined
      share.tickets.clear()
      share.conns.forEach((c) =>
        drop(c, 'The other computer has a new address. Ask for a new link.', 'bye')
      )
    }
    close()
    await door(RELAY, true, through)
    // The last share may have been stopped meanwhile.
    if (!shares.size) {
      close()
    }
  }
  function relayState(state: RelayState) {
    if (state !== reach) {
      reach = state
      hooks.audit(`remote: relay ${state}`)
      hooks.changed()
    }
  }
  const full = () => counted.size >= 16
  function enter(
    path: string,
    ip: string,
    upgrade: (then: (ws: Line) => void) => void,
    key: Uint8Array,
    caller?: Caller
  ) {
    const share = shares.get(path)
    if (!share || (!caller && full())) {
      return false
    }
    upgrade((ws) => connect(ws, share, ip, false, key, caller))
    return true
  }
  function open(store: ReturnType<typeof hostStore>, to: string) {
    const phones = phoneDoor<Share>({
      find: (path) => (shares.get(path)?.phone ? shares.get(path) : undefined),
      full,
      connect: (line, share, ip) => connect(line, share, ip, true),
      audit: hooks.audit
    })
    return openListener(store, to, phones, enter, trust.port(to))
  }
  /** Not used for an hour, or a day old. A phone that only looks may stay. */
  function over(share: Share, c: Conn) {
    if (c.phone) {
      const { input } = share.phones.get(c.device!) ?? c
      return rightsOf(share, c) === 'full' && past(input) > UNUSED
    }
    return past(c.input) > UNUSED || past(c.since) > DAY
  }
  const idle = setInterval(() => {
    for (const share of shares.values()) {
      for (const [ticket, { gone }] of share.tickets) {
        if (gone && past(gone) > SAME) {
          share.tickets.delete(ticket)
        }
      }
      for (const c of share.conns) {
        if (c.live && past(c.seen) > 30000) {
          c.ws.terminate()
        } else if (c.trusted && !trust.find(c.device, c.key)) {
          drop(c, 'This device is not trusted any more.', 'bye')
        } else if (c.live && over(share, c)) {
          if (c.trusted || share.phones.has(c.device!)) {
            // It comes back by itself: then it is asked for the password, or the person here is asked.
            hooks.audit(`remote: ${c.name} (${c.device}) has to be let in again`)
            forgetTicket(c)
            shut(c.ws, 1000)
          } else {
            drop(c, 'This connection has ended by itself. Ask for a new link.', 'bye')
          }
        }
      }
    }
    trust.tick(shares.size > 0)
    void again()
  }, 5000)
  idle.unref()
  const newLink = (share: Share, confirm: boolean, write: boolean) =>
    freshLink(share, confirm, write, hooks.changed)
  const offered = (to: string) =>
    to === RELAY ? !!relay() : addresses().some((a) => a.address === to)
  /** Shares one Director; without a link until one is made. */
  async function begin(run: string, to: string, rights: Rights, id?: string, patient = false) {
    await door(to, patient)
    const same = byRun(run)
    if (same) {
      return same
    }
    const share: Share = {
      run,
      id: id ?? wire.b64(randomBytes(9)),
      rights,
      phones: new Map(),
      tickets: new Map(),
      once: new Set(),
      strikes: 0,
      conns: new Set()
    }
    shares.set(share.id, share)
    keep(share).catch(() => undefined)
    notice = store?.renew
      ? 'Devices you always allowed before are asked about once more: choose “Trust this device” then.'
      : ''
    if (store) {
      store.renew = false
    }
    const where = room ? `the relay ${through}` : `${address}:${listener?.port}`
    hooks.audit(`remote: sharing started on ${where}, ${rights}`)
    return share
  }
  let opening = false
  /**
   * After a restart: what was reachable for trusted devices is shared again, without a link, so
   * nobody new can ask. Tried again while the network is not there yet.
   */
  async function again() {
    if (opening || !started) {
      return
    }
    opening = true
    try {
      const due = () =>
        trust
          .again()
          .find(
            ([run, s]) => offered(s.address) && !byRun(run) && (!listener || address === s.address)
          )
      while (due()) {
        // Where nothing can be written, it may have been stopped and that was not saved.
        await trust.saved()
        // That may have taken long: what counts is what the person chose until now.
        const next = due()
        if (next) {
          const [run, kept] = next
          await begin(run, kept.address, kept.rights, kept.id, true)
          hooks.changed()
        }
      }
    } catch {
      // Written down where it went wrong; the next look is in a few seconds.
    }
    opening = false
  }
  let started = false
  const everyone = (id: string, job: (c: Conn, share: Share) => void) =>
    shares.forEach((s) => s.conns.forEach((c) => c.device === id && job(c, s)))
  function tell(share: Share, c: Conn) {
    if (c.live) {
      const rights = rightsOf(share, c)
      hooks.left(c.who, rights)
      send(c, { t: 'rights', rights })
    }
  }
  /** What the person here sets for this computer as a whole, whichever tab is open. */
  async function home(c: Command) {
    const id = c.id ?? ''
    if (c.action === 'sharePassword') {
      const cut = () => {
        for (const s of shares.values()) {
          s.tickets.clear()
          s.phones.clear()
          s.once.clear()
          s.conns.forEach(
            (x) => x !== s.asking?.conn && drop(x, 'The password was changed.', 'bye')
          )
        }
      }
      const had = await trust.setPassword(c.text ?? '', cut)
      hooks.audit(`remote: the password was ${had ? 'changed' : 'set'}`)
    } else if (c.action === 'shareStay') {
      await trust.stay(c.force === true)
      await Promise.all([...shares.values()].map((s) => keep(s)))
      hooks.audit(`remote: stay reachable for trusted devices: ${c.force === true ? 'on' : 'off'}`)
    } else if (c.action === 'shareNewAddress') {
      await newAddress()
    } else if (c.action === 'shareSeen') {
      await trust.seen()
    } else if (c.action === 'shareWrite') {
      const write = c.write === true
      // What counts now, not what was asked for: it may have been taken away meanwhile.
      const now = () =>
        everyone(id, (x, s) => {
          x.write = x.trusted ? !!trust.find(id, x.key)?.write : x.write
          tell(s, x)
        })
      const saving = trust.write(id, write)
      if (!write) {
        now()
      }
      await saving.finally(now)
      hooks.audit(`remote: device ${id.slice(0, 16)} may ${c.write === true ? 'write' : 'look'}`)
    } else if (c.action === 'shareRemove') {
      // The line first: it ends also when the file cannot be written.
      shares.forEach((s) => forgetDevice(s, id))
      everyone(id, (x) => drop(x, REMOVED, 'bye'))
      await trust.remove(id)
      hooks.audit(`remote: device ${id.slice(0, 16)} removed`)
    } else {
      return false
    }
    hooks.changed()
    return true
  }
  /** What the person at this computer does with a share. Only this computer's own window sends these. */
  async function act(c: Command, run: string) {
    if (await home(c)) {
      return
    }
    const share = byRun(run)
    if (c.action === 'shareStart' && !share) {
      const to = c.text ?? ''
      if (!offered(to)) {
        throw new Error('Choose one of this computer’s addresses.')
      }
      const rights = c.name === 'view' ? 'view' : 'full'
      newLink(await begin(run, to, rights, trust.kept(run)?.id), !c.force, c.write === true)
    } else if (!share) {
      return
    } else if (c.action === 'shareLink') {
      newLink(share, !c.force, c.write === true)
    } else if (c.action === 'sharePhone') {
      if (room) {
        throw new Error('A phone cannot connect through the relay. Share on your network for that.')
      }
      share.phone = c.text !== 'off'
      hooks.audit(`remote: phones ${share.phone ? 'let in' : 'kept out'}`)
      if (!share.phone) {
        forgetPhones(share)
        share.conns.forEach((x) => x.phone && drop(x, 'Phones were switched off there.', 'bye'))
      }
    } else if (c.action === 'shareRights') {
      share.rights = c.text === 'view' ? 'view' : 'full'
      share.conns.forEach((x) => tell(share, x))
      hooks.audit(`remote: rights changed to ${share.rights}`)
      hooks.changed()
      await keep(share)
    } else if (c.action === 'shareStop') {
      await end(share, 'Sharing was stopped on the other computer.').catch(() => {
        throw new Error(
          'Sharing has stopped, but that could not be saved. Director goes on trying: do not close it yet.'
        )
      })
    } else if (c.action === 'shareCode') {
      if (share.asking?.device === c.id) {
        typed(share, c.text ?? '', drop)
      }
    } else if (c.action === 'shareAnswer') {
      const asking = share.asking?.device === c.id ? share.asking : undefined
      const choice = (['once', 'while', 'trust'] as Choice[]).find((x) => x === c.text)
      await asking?.answer(choice ?? 'deny', c.write === true)
    }
    hooks.changed()
  }
  const publish = (run: string, view: () => View) => publishView(byRun(run), view, shares)
  return {
    act,
    publish,
    runs: () => [...shares.values()].map((s) => s.run),
    end: (run: string) => {
      const share = byRun(run)
      if (share) {
        void end(share, 'That Director was closed on the other computer.')
        trust.keep(run).catch(() => undefined)
      }
    },
    state: (run: string) =>
      shareState(byRun(run), [...shares.values()], trust.state(), {
        address,
        port: listener?.port ?? 0,
        fingerprint,
        notice,
        openKey: readable,
        ...(room && { relay: through, room, reach }),
        offered: relay()
      }),
    /** The tabs are there: what stays reachable is shared again. */
    start() {
      started = true
      return again()
    },
    /** Cuts every socket as a network break would; the share stays on. */
    cut: () => pending.forEach((ws) => ws.terminate()),
    stop() {
      stopped = true
      clearInterval(idle)
      shares.forEach((share) => end(share, 'The other computer closed Director.', true))
    }
  }
}
