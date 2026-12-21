import { usage } from './windows-counters'
export type LinuxMemory = {
  free: number
  total: number
  unused?: number
  cache?: number
  used?: number
}
const amount = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
export function linuxRam(data: LinuxMemory) {
  const ram = usage(data.free, data.total)
  if (!ram) {
    return
  }
  const unused = amount(data.unused) && data.unused <= ram.total ? data.unused : undefined
  const cache =
    amount(data.cache) && data.cache + (unused ?? 0) <= ram.total ? data.cache : undefined
  return { ...ram, unused, cache, used: amount(data.used) ? data.used : undefined }
}
export function parseLinuxMemory(raw: string) {
  const values = new Map(
    Array.from(raw.matchAll(/^(\w+):\s+(\d+) kB$/gm), ([, key, n]) => [key, Number(n) * 1024])
  )
  const get = (key: string) => values.get(key) ?? Number.NaN
  return linuxRam({
    free: get('MemAvailable'),
    total: get('MemTotal'),
    unused: get('MemFree'),
    cache: get('Buffers') + get('Cached') - get('Shmem') + get('SReclaimable')
  })
}
export function reusable(ram?: LinuxMemory) {
  if (!ram || (ram.unused == null && ram.cache == null)) {
    return
  }
  return Math.min(ram.free, (ram.unused ?? 0) + (ram.cache ?? 0))
}
let guest: { at: number; ram: LinuxMemory } | undefined
export function receiveUbuntu(raw: LinuxMemory, at = Date.now()) {
  const ram = linuxRam(raw)
  if (ram) {
    guest = { at, ram }
  }
}
export const ubuntuMemory = (at = Date.now()) =>
  guest && at - guest.at < 30000 ? guest.ram : undefined

export const heldOf = (ram: { free: number }, unused: unknown) =>
  amount(unused) ? Math.max(0, ram.free - unused) : 0
