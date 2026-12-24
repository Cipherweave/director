import { hostname, networkInterfaces } from 'node:os'
import type { TrustState } from './remote-trust'
import { moment, rightsOf, usable, type Share, type Conn, type Hooks } from './remote-admit'
import type { Rights } from './remote-rules'
import type { FirewallNote } from './remote-gate'
import type { RelayState } from './relay-line'
import { LINK_LIFE, formatLink, phoneLink } from './remote-wire'

/** The name this computer shows to the other one. */
export const deviceName = () =>
  (process.env.APP_DEVICE_NAME || hostname() || 'Computer').slice(0, 40)
/** The addresses of this computer another one could reach: its networks, a VPN, or only itself. */
type Address = { address: string; label: string }
/** Stands for an address where a share goes through the relay of the settings. */
export const RELAY = 'relay'
/**
 * The IPv4 addresses of a list of network cards, as the system reports it. Windows lists cards
 * with no address, cards that are down, link local addresses and several addresses per card: only
 * a real IPv4 address of a card that is up is offered, each once.
 */
export function listAddresses(cards: unknown): Address[] {
  const list: Address[] = []
  if (cards && typeof cards === 'object') {
    for (const [name, items] of Object.entries(cards)) {
      for (const a of Array.isArray(items) ? items : []) {
        const address = a?.address
        // Older systems report the family as the number 4.
        const v4 = a?.family === 'IPv4' || a?.family === 4
        if (
          v4 &&
          !a.internal &&
          typeof address === 'string' &&
          /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) &&
          !address.startsWith('169.254.') &&
          !address.startsWith('127.') &&
          address !== '0.0.0.0' &&
          !list.some((x) => x.address === address)
        ) {
          list.push({ address, label: `${address} (${String(name).slice(0, 60)})` })
        }
      }
    }
  }
  // Switches that exist only inside this computer (WSL, Hyper-V) come last: nobody else reaches them.
  const inside = (a: Address) => Number(/vEthernet|VirtualBox|VMware|docker|\(br-/i.test(a.label))
  list.sort((a, b) => inside(a) - inside(b))
  return [...list, { address: '127.0.0.1', label: '127.0.0.1 (this computer only)' }]
}
let listed: { at: number; list: Address[] } | undefined
export function addresses() {
  // The view is drawn many times a second; the network cards are asked at most every few seconds.
  if (listed && Date.now() - listed.at < 4000 && Date.now() >= listed.at) {
    return listed.list
  }
  let cards: unknown
  try {
    cards = networkInterfaces()
  } catch {
    // The system could not list its cards: sharing with this computer itself still works.
  }
  listed = { at: Date.now(), list: listAddresses(cards) }
  return listed.list
}
export type ShareState = {
  on: boolean
  addresses: ReturnType<typeof addresses>
  address: string
  port: number
  /** It goes through the relay, and this is how the way there is. */
  reach?: RelayState
  /** Another Director of this computer is shared: the address is already chosen. */
  fixed: boolean
  rights: Rights
  link?: string
  /** Phones are let in; the link their camera reads, while it can be used. */
  phone?: boolean
  phoneLink?: string
  expires?: number
  used?: boolean
  confirm?: boolean
  notice?: string
  /** The key of this computer is kept in a file that is not sealed. */
  openKey: boolean
  /** Windows Firewall keeps other computers out at the chosen address: the share waits. */
  firewall?: FirewallNote
  /** Who is connected to this Director, and phones that may come back while it is shared. */
  devices: { id: string; name: string; rights: Rights; connected: boolean }[]
  /** Everybody connected to any Director of this computer. */
  guests: { name: string; rights: Rights }[]
  trust: TrustState
  /** A new device waits for the person here: shown whichever tab is open. */
  asking?: {
    run: string
    device: string
    name: string
    /** The most that may be allowed. */
    rights: Rights
    phone?: boolean
    /** Allowed before, and not used for an hour. */
    again?: boolean
    /** Where it comes from. */
    relay: boolean
    ip: string
    keyless?: boolean
    right?: boolean
    wrong: number
  }
}
/** What the share panel of one Director shows. The secret is in it only while its link can be used. */
export function shareState(
  share: Share | undefined,
  all: Share[],
  trust: TrustState,
  host: {
    address: string
    port: number
    fingerprint: string
    notice: string
    openKey: boolean
    relay?: string
    room?: string
    reach?: RelayState
    /** The relay of the settings: sharing through it is offered. */
    offered?: string
  }
): ShareState {
  const guest = (s: Share, c: Conn) => ({ name: c.name, rights: rightsOf(s, c) })
  const live = (s: Share) =>
    [...s.conns].filter((c) => c.live && c.device && c.ws.readyState === c.ws.OPEN)
  const link = share?.link
  const open = usable(link) ? link : undefined
  const waiting = all.find((s) => s.asking)
  const { relay, room, fingerprint } = host
  const ports = { host: relay ?? host.address, port: host.port, fingerprint, relay, room }
  const whole = open && share && { ...ports, share: share.id, secret: open.secret }
  return {
    on: !!share,
    addresses: [
      ...(host.offered ? [{ address: RELAY, label: 'Works from any network' }] : []),
      ...addresses()
    ],
    address: host.address,
    port: host.port,
    fixed: all.length > 0,
    rights: share?.rights ?? 'full',
    link: whole ? formatLink(whole) : undefined,
    phone: !!share?.phone,
    reach: host.reach,
    phoneLink: whole && share?.phone && !relay ? phoneLink(whole) : undefined,
    expires: open && open.made.clock + LINK_LIFE,
    used: link?.used,
    confirm: link?.confirm,
    notice: host.notice || undefined,
    openKey: host.openKey,
    devices: share
      ? live(share).map((c) => ({ id: c.device!, ...guest(share, c), connected: true }))
      : [],
    guests: all.flatMap((s) => live(s).map((c) => guest(s, c))),
    trust,
    asking: waiting?.asking && {
      run: waiting.run,
      device: waiting.asking.device,
      name: waiting.asking.name,
      rights: waiting.rights,
      phone: waiting.asking.phone,
      again: waiting.asking.again,
      relay: !!waiting.asking.conn.caller,
      ip: waiting.asking.conn.ip,
      keyless: waiting.asking.keyless,
      right: waiting.asking.right,
      wrong: waiting.asking.wrong
    }
  }
}

export function disconnected(share: Share, c: Conn, hooks: Hooks) {
  clearTimeout(c.timer)
  share.conns.delete(c)
  if (share.asking?.conn === c) {
    clearTimeout(share.asking.timer)
    share.asking = undefined
  }
  const ticket = share.tickets.get(c.ticket ?? '')
  if (ticket) {
    ticket.gone = moment()
  }
  if (c.live) {
    const sent = [...c.kinds].map(([k, n]) => `${k} ${n}`).join(', ')
    hooks.audit(`remote: ${c.name} (${c.device}) disconnected; sent: ${sent || 'nothing'}`)
    hooks.left(c.who, !!c.sized)
  }
}
