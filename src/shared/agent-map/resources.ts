export type Limit = {
  account: string
  window: string
  left: number
  reset: number | null
  resetLabel?: string
  at: number
  out?: number
  stale: boolean
}
export type Usage = { free: number; total: number }
/** Which memory a process takes: Ubuntu inside Windows, or the computer's own. */
export type Side = 'ubuntu' | 'own'
export type AgentLoad = {
  name: string
  /** The map row it belongs to, since when it is seen, and whether its memory is really known. */
  id?: string
  since?: number
  measured?: boolean
  side?: Side
  memory: number
  cpu: number
  processes: { pid: number; memory: number; cpu: number }[]
}
export type Computer = {
  at: number
  cpu?: number
  gpu?: number
  /** Every adapter's utilisation, busiest first (Windows). */
  gpus?: number[]
  gpuTemperature?: number
  memory?: Usage
  standby?: number
  zero?: number
  windows?: Usage
  wsl?: Usage & { unused?: number; cache?: number; used?: number }
  compressed?: number
  /** Part of Ubuntu's free memory that Windows has handed over already (its file cache). */
  wslHeld?: number
  /** When the oldest of the memory numbers above was read. */
  memoryAt?: number
  disk?: Usage & { folder?: string }
  diskMBps?: number
  diskDelta?: number
  agents: AgentLoad[]
  limits: Limit[]
}
export function percent(usage?: Usage) {
  return usage && usage.total > 0
    ? Math.max(0, Math.min(100, 100 * (1 - usage.free / usage.total)))
    : undefined
}
/** Numbers that can be true. */
export const possible = (u?: Usage): u is Usage =>
  !!u && u.total > 0 && u.free >= 0 && u.free <= u.total
const mib = 1024 ** 2
const gib = 1024 ** 3
export const MEMORY_WARN = 1536 * mib
const mb = (bytes: number) => Math.max(0, Math.floor(bytes / mib))

export function alarms(s: Computer) {
  const a = new Map<string, string>()
  for (const [key, v] of Object.entries({
    Memory: percent(s.memory),
    CPU: s.cpu,
    GPU: s.gpu,
    Disk: percent(s.disk)
  })) {
    if (v != null) {
      a.set(key, v >= 90 ? `${key} at ${v.toFixed(1)}%` : '')
    }
  }
  for (const l of s.limits) {
    if (!l.stale) {
      a.set(
        l.account + l.window,
        l.left < 10 ? `${l.account} ${l.window} has ${l.left.toFixed(1)}% left` : ''
      )
    }
  }
  return a
}

export function diskCapacity(data: Pick<Computer, 'disk'>) {
  if (data.disk && data.disk.free < gib) {
    const folder = data.disk.folder ? ` Check ${data.disk.folder}.` : ''
    return `Not enough disk space. ${mb(data.disk.free)} MB free. At least ${mb(gib)} MB needed.${folder}`
  }
  return ''
}
