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
export type AgentLoad = {
  name: string
  memory: number
  cpu: number
  processes: { pid: number; memory: number; cpu: number }[]
}
export type Computer = {
  at: number
  cpu?: number
  gpu?: number
  gpuTemperature?: number
  memory?: Usage
  standby?: number
  zero?: number
  windows?: Usage
  wsl?: Usage
  disk?: Usage
  diskDelta?: number
  agents: AgentLoad[]
  limits: Limit[]
}
export type Resources = Computer & { room: number; reason: string; summary: string }
export function percent(usage?: Usage) {
  return usage && usage.total > 0
    ? Math.max(0, Math.min(100, 100 * (1 - usage.free / usage.total)))
    : undefined
}
export function assess(c: Computer): Resources {
  const gib = 1024 ** 3
  const cost = Math.max(1.25 * gib, ...c.agents.map((a) => a.memory * 1.25))
  const budget = c.memory
    ? Math.floor((c.memory.free - Math.max(gib, c.memory.total * 0.08)) / cost)
    : 0
  const caps: [number, string][] = [[budget, c.memory ? 'memory' : 'memory unavailable']]
  for (const ram of [c.wsl, c.windows]) {
    if (ram && ram !== c.memory) {
      caps.push([Math.floor((ram.free - Math.max(gib, ram.total * 0.08)) / cost), 'memory'])
    }
  }
  if (c.cpu != null) {
    caps.push([Math.floor((100 - c.cpu) / 10), 'CPU'])
  }
  if (c.disk && c.disk.free < gib) {
    caps.push([0, 'disk'])
  }
  const groups = new Map<string, number>()
  for (const l of c.limits) {
    if (!l.stale) {
      groups.set(l.account, Math.min(groups.get(l.account) ?? 100, l.left))
    }
  }
  if (groups.size) {
    caps.push([Math.ceil(Math.max(...groups.values()) / 10), 'limits'])
  }
  const [max, reason] = caps.sort(([a], [b]) => a - b)[0]
  const room = Math.max(0, max)
  return {
    ...c,
    room,
    reason,
    summary: `Room for ${room} more ${room === 1 ? 'agent' : 'agents'} · ${reason}`
  }
}
export function alarms(s: Resources) {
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

export function capacity(data: Resources) {
  if ((percent(data.memory) ?? 0) > 92 || (data.room === 0 && data.reason === 'memory')) {
    return 'Not enough free memory for another agent.'
  }
  if (data.room !== 0) {
    return ''
  }
  if (data.reason === 'CPU') {
    return 'CPU use is too high for another agent.'
  }
  if (data.reason === 'disk') {
    return 'Free up disk space before starting another agent.'
  }
  if (data.reason === 'limits') {
    return 'No usage left on the available plans.'
  }
  return 'Waiting for a memory reading before starting another agent.'
}
