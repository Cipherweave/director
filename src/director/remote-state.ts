import { hostname, networkInterfaces } from 'node:os'
import type { Device } from './remote-store'
import { sessionDevice, type Share, type Conn, type Hooks } from './remote-admit'
import type { Rights } from './remote-rules'
import type { FirewallNote } from './remote-gate'
import { formatLink, linkCode, phoneLink } from './remote-wire'

/** The name this computer shows to the other one. */
export const deviceName = () =>
  (process.env.APP_DEVICE_NAME || hostname() || 'Computer').slice(0, 40)
/** The addresses of this computer another one could reach: its networks, a VPN, or only itself. */
type Address = { address: string; label: string }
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
  /** Another Director of this computer is shared: the address is already chosen. */
  fixed: boolean
  rights: Rights
  link?: string
  /** Phones are let in; the link their camera reads, while it can be used. */
  phone?: boolean
  phoneLink?: string
  code?: string
  expires?: number
  used?: boolean
  confirm?: boolean
  notice?: string
  /** Windows Firewall keeps other computers out at the chosen address: the share waits. */
  firewall?: FirewallNote
  /** stays: it may come back by itself while this share is on. */
  devices: { id: string; name: string; always: boolean; stays: boolean; connected: boolean }[]
  /** A new device waits for the click: shown whichever tab is open. */
  asking?: {
    run: string
    device: string
    name: string
    code: string
    rights: Rights
    phone?: boolean
  }
}
/** What the share panel of one Director shows. The secret is in it only while its link can be used. */
export function shareState(
  share: Share | undefined,
  all: Share[],
  always: Record<string, Device>,
  host: { address: string; port: number; fingerprint: string; notice: string }
): ShareState {
  const devices = new Map<string, ShareState['devices'][number]>()
  for (const [id, d] of Object.entries(always)) {
    if (!share || d.run === share.run) {
      devices.set(id, { id, name: d.name, always: true, stays: true, connected: false })
    }
  }
  for (const c of share?.conns ?? []) {
    if (c.live && c.device) {
      const stays = share!.session.has(sessionDevice(c))
      const always = devices.has(c.device)
      devices.set(c.device, { id: c.device, name: c.name, always, stays, connected: true })
    }
  }
  const link = share?.link
  const usable = link && !link.used && link.expires > Date.now()
  const waiting = all.find((s) => s.asking)
  const ports = { host: host.address, port: host.port, fingerprint: host.fingerprint }
  const whole = usable && { ...ports, share: share.id, secret: link.secret }
  return {
    on: !!share,
    addresses: addresses(),
    address: host.address,
    port: host.port,
    fixed: all.length > 0,
    rights: share?.rights ?? 'full',
    link: whole ? formatLink(whole) : undefined,
    phone: !!share?.phone,
    phoneLink: whole && share.phone ? phoneLink(whole) : undefined,
    code: usable
      ? linkCode({ share: share.id, fingerprint: host.fingerprint, secret: link.secret })
      : undefined,
    expires: usable ? link.expires : undefined,
    used: link?.used,
    confirm: link?.confirm,
    notice: host.notice || undefined,
    devices: [...devices.values()],
    asking: waiting?.asking && {
      run: waiting.run,
      device: waiting.asking.device,
      name: waiting.asking.name,
      code: waiting.asking.code,
      rights: waiting.rights,
      phone: waiting.asking.phone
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
  if (c.live) {
    const sent = [...c.kinds].map(([k, n]) => `${k} ${n}`).join(', ')
    hooks.audit(`remote: ${c.name} (${c.device}) disconnected; sent: ${sent || 'nothing'}`)
    hooks.left(c.who, !!c.sized)
  }
}
