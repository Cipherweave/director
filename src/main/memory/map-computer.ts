import { parseLinuxMemory, linuxRam, heldInAll, heldOf, type LinuxMemory } from './linux-reusable'
import { diskChange, localDiskRate } from './disk-activity'
import { readFile, statfs } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { runProcess, spawnProcess } from '@director/process-host'
import type { AgentLoad, Computer } from '../../shared/agent-map/resources'
import { patience } from '../../director/start-aside'
import type { Job } from '../../director/observed-jobs'
import { percent } from '../../shared/agent-map/resources'
import { nvidiaReading, usage, windowsCounters, windowsReading, type Win } from './windows-counters'
import { listAgentProcessRoots, readAgentProcessChat } from './agent-process-registry'
import { enumerateHostProcesses } from './host-process-index'
import { collectHostMemory } from './host-memory'
import { keeperList } from './keeper-reader'
import type { KeeperList, Limit } from '../../shared/agent-map/keeper'
import { collectSubtree } from './process-index'
import type { Metric } from '../../shared/agent-map/shares'
import type { ShareReading } from './share-parts'

const native = process.platform === 'win32'
// Only the session's own host knows which orphans are its own there: neither system tells.
const hosted = native || process.platform === 'darwin'
export const jobRows = new Map<number, Computer['agents'][number]['processes']>()
/** When each list came. One that is no longer renewed measures nothing. */
const heard = new WeakMap<object, number>()
export function ubuntuMemory(now = Date.now()) {
  return ubuntu && now - ubuntu.at < 30000 ? ubuntu : undefined
}
/** The processes a session's own process owner lists (undefined: this line is not that list). */
export function jobList(line: string): Job[] | undefined {
  try {
    const v = JSON.parse(line)
    return Array.isArray(v?.jobs)
      ? v.jobs.filter(
          (j: { pid?: unknown; cmd?: unknown }) =>
            Number.isSafeInteger(j?.pid) && typeof j?.cmd === 'string'
        )
      : undefined
  } catch {
    return undefined
  }
}
/** Ubuntu's memory as a session's host in there reports it (the app itself runs on Windows). */
let ubuntu: { at: number; ram: LinuxMemory; held: number } | undefined
/** The sessions whose host reports from Ubuntu. Bounded by the sessions of one app run. */
const inUbuntu = new Set<number>()
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
export function reportJob(pid: number, line: string): number | undefined {
  try {
    const v = JSON.parse(line)
    if (Array.isArray(v.processes)) {
      inUbuntu.delete(pid)
      const rows = v.processes.filter(
        (p: Record<string, unknown>) => amount(p?.pid) && amount(p.memory) && amount(p.cpu)
      )
      jobRows.set(pid, rows)
      heard.set(rows, Date.now())
    }
    const ram = v.ubuntu && linuxRam(v.ubuntu)
    if (ram) {
      ubuntu = { at: Date.now(), ram, held: heldOf(ram, v.ubuntu.unused) }
      inUbuntu.add(pid)
    }
    const count = typeof v === 'number' ? v : v.tasks
    return Number.isSafeInteger(count) && count >= 0 ? count : undefined
  } catch {
    return undefined
  }
}
const linux = process.platform === 'linux'
const wsl = linux && /microsoft/i.test(os.release())
let worker: ReturnType<typeof spawnProcess> | undefined
let pending: ((v: Win) => void) | undefined
let shareRequest = 0
const shareReplies = new Map<number, (reading?: ShareReading) => void>()
let idle: ReturnType<typeof setTimeout>
let retry = 0
let fails = 0
export const retryDelay = (misses: number) => Math.min(3000 * 2 ** Math.min(misses, 7), 300000)
function giveUp() {
  retry = Date.now() + retryDelay(fails++)
}
export function closeCounters() {
  const child = worker
  worker = undefined
  pending?.({})
  for (const finish of shareReplies.values()) finish()
  clearTimeout(idle)
  child?.stdin?.end()
  child?.kill()
}
function counterWorker() {
  if ((!wsl && !native) || Date.now() < retry) {
    return
  }
  if (!worker) {
    const program = native
      ? join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe')
      : '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
    const child = spawnProcess({
      program,
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsCounters],
      stdio: ['pipe', 'pipe', 'ignore']
    })
    worker = child
    const fail = () => {
      if (worker === child) {
        giveUp()
        closeCounters()
      }
    }
    child.on('error', fail).on('exit', fail)
    child.stdin?.on('error', fail)
    if (child.stdout) {
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (child !== worker) {
          return
        }
        try {
          const reply = JSON.parse(line)
          if (Number.isSafeInteger(reply?.request)) {
            shareReplies.get(reply.request)?.(reply.reading ?? undefined)
            return
          }
          const reading = windowsReading(line)
          fails = 0
          pending?.(reading)
        } catch {
          fail()
        }
      })
    }
  }
  return worker
}
function restCounters() {
  clearTimeout(idle)
  idle = setTimeout(closeCounters, 60000)
  idle.unref()
}
let lastShares: Promise<unknown> = Promise.resolve()
/** One after the other: Windows answers no second question while it works on one. */
export function readWindowsShares(metric: Metric): Promise<ShareReading | undefined> {
  const answer = lastShares.then(() => askWindowsShares(metric))
  lastShares = answer.catch(() => undefined)
  return answer
}
function askWindowsShares(metric: Metric): Promise<ShareReading | undefined> {
  const child = counterWorker()
  if (!child) return Promise.resolve(undefined)
  clearTimeout(idle)
  const id = ++shareRequest
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(), 20000)
    const finish = (reading?: ShareReading) => {
      clearTimeout(timer)
      shareReplies.delete(id)
      if (worker === child) restCounters()
      resolve(reading)
    }
    shareReplies.set(id, finish)
    child.stdin?.write(`shares ${id} ${metric}\n`)
  })
}
async function windows(): Promise<Win> {
  const child = counterWorker()
  if (!child) return {}
  // It rests from its answer on, not from the question: its start may take long.
  clearTimeout(idle)
  return new Promise((resolve) => {
    const enough = patience(child, 12000, () => {
      giveUp()
      closeCounters()
    })
    pending = (v) => {
      pending = undefined
      enough()
      if (worker === child) restCounters()
      resolve(v)
    }
    child.stdin?.write('sample\n')
  })
}
function ticks() {
  return os
    .cpus()
    .reduce(
      ([idle, total], c) => [
        idle + c.times.idle,
        total + Object.values(c.times).reduce((x, y) => x + y, 0)
      ],
      [0, 0]
    )
}
let prev = ticks()
async function cpu() {
  if (Date.now() - started < 150) {
    await new Promise((r) => setTimeout(r, 160))
  }
  const [idle, total] = ticks()
  const v = total > prev[1] ? 100 * (1 - (idle - prev[0]) / (total - prev[1])) : undefined
  prev = [idle, total]
  return v
}
const started = Date.now()
/** What Linux has for new programs (its cache counts), and the part of it nothing uses at all. */
export function meminfo(text: string) {
  const ram = parseLinuxMemory(text)
  return ram && { ram, held: heldOf(ram, ram.unused) }
}
async function memory() {
  if (linux) {
    return meminfo(await readFile('/proc/meminfo', 'utf8'))
  }
  const mac = process.platform === 'darwin' ? await collectHostMemory() : undefined
  const ram = usage(mac?.availableMemory ?? os.freemem(), os.totalmem())
  return ram && { ram, held: 0 }
}
let gpuRetry = 0
/** Linux and macOS. On Windows its reader brings the graphics card too: no program start of ours. */
async function gpu() {
  if (native || wsl || Date.now() < gpuRetry) {
    return
  }
  try {
    if (linux) {
      const busy = await Promise.all(
        [0, 1, 2, 3].map((i) =>
          readFile(`/sys/class/drm/card${i}/device/gpu_busy_percent`, 'utf8')
            .then(Number)
            .catch(() => Number.NaN)
        )
      )
      if (busy.some(Number.isFinite)) {
        return { gpu: Math.max(...busy.filter(Number.isFinite)) }
      }
    }
    const mac = process.platform === 'darwin'
    const r = await runProcess({
      program: mac ? '/usr/sbin/ioreg' : 'nvidia-smi',
      args: mac
        ? ['-r', '-c', 'IOAccelerator']
        : ['--query-gpu=utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
      timeoutMs: 1500,
      maxOutputBytes: 1024 * 1024
    })
    const load = Number(r.stdout.match(/"Device Utilization %"\s*=\s*(\d+)/)?.[1])
    const row = mac ? (Number.isFinite(load) ? { gpu: load } : undefined) : nvidiaReading(r.stdout)
    if (r.code === 0 && row) {
      return row
    }
  } catch {}
  gpuRetry = Date.now() + 60000
}
let recentIndex: Awaited<ReturnType<typeof enumerateHostProcesses>> | undefined
export const lastProcessIndex = () => recentIndex
const firstSeen = new Map<number, number>()
async function agents(): Promise<AgentLoad[]> {
  recentIndex = undefined
  const roots = listAgentProcessRoots()
  const now = Date.now()
  const before = new Map(firstSeen)
  firstSeen.clear()
  for (const { pid } of roots) {
    firstSeen.set(pid, before.get(pid) ?? now)
  }
  if (!roots.length) {
    return []
  }
  const index = hosted
    ? undefined
    : await enumerateHostProcesses({ trackCpu: true, withStartTimes: true })
  recentIndex = index
  const seen = new Set<number>()
  return roots
    .map(({ pid, agentSessionId }) => {
      const info = agentSessionId && readAgentProcessChat(agentSessionId)
      const rows = (
        index
          ? collectSubtree(index, pid, seen, false).flatMap((id) => {
              seen.add(id)
              const row = index.byPid.get(id)
              return row ? [{ pid: id, memory: row.memory, cpu: row.cpu }] : []
            })
          : [...(jobRows.get(pid) ?? [])]
      ).sort((a, b) => b.memory - a.memory)
      return {
        id: agentSessionId ?? undefined,
        since: firstSeen.get(pid),
        // No list, or an empty one, is "not known": never "takes nothing".
        measured: rows.length > 0 && (!!index || now - (heard.get(jobRows.get(pid)!) ?? 0) < 12000),
        side: wsl || inUbuntu.has(pid) ? ('ubuntu' as const) : ('own' as const),
        name: info ? info.agent : 'Shared agent',
        memory: rows.reduce((s, p) => s + p.memory, 0),
        cpu: rows.reduce((s, p) => s + p.cpu, 0),
        processes: rows.slice(0, 5)
      }
    })
    .sort((a, b) => b.memory - a.memory)
}
export const ubuntuJob = (pid: number) => inUbuntu.has(pid)
export function shareJob(pid: number, now = Date.now()) {
  const rows = jobRows.get(pid)
  return rows?.length && now - (heard.get(rows) ?? 0) < 12000 ? rows : undefined
}
let latest: Computer | undefined
export const lastComputer = () => latest
let lastAgents: AgentLoad[] = []
export async function computer(): Promise<Computer> {
  const [win, here, load, graphics, tree, rate, volume] = await Promise.all([
    windows().catch((): Win => ({})),
    memory().catch(() => undefined),
    cpu(),
    gpu(),
    // A failed look at the processes is not "all of them ended".
    agents()
      .then((list) => (lastAgents = list))
      .catch(() => lastAgents.map((a) => ({ ...a, measured: false }))),
    native || wsl ? undefined : localDiskRate().catch(() => undefined),
    wsl
      ? undefined
      : statfs(native ? 'C:\\' : os.homedir())
          .then((d) => usage(d.bavail * d.bsize, d.blocks * d.bsize))
          .catch(() => undefined)
  ])
  const at = Date.now()
  const disk = win.disk ?? volume
  const local = here?.ram
  const inside = wsl ? here : native ? ubuntuMemory(at) : undefined
  return (latest = {
    at,
    windows: native ? (win.ram ?? local) : win.ram,
    standby: win.standby,
    zero: win.zero,
    compressed: win.compressed,
    wsl: inside?.ram,
    wslHeld: heldInAll(inside, win),
    memory: native
      ? (win.ram ?? local)
      : (percent(win.ram) ?? -1) > (percent(local) ?? -1)
        ? win.ram
        : local,
    disk,
    diskMBps: native || wsl ? win.diskMBps : rate,
    diskDelta: await diskChange(disk, at),
    // Task Manager's own counter (the Windows host), never the Linux guest's or Node's tick view.
    cpu: win.cpu ?? (wsl ? undefined : load),
    ...graphics,
    ...(win.gpu != null
      ? { gpu: win.gpu, gpus: win.gpus, gpuTemperature: win.gpuTemperature }
      : {}),
    agents: tree,
    limits: []
  })
}

/** Use an entire pair from one reading, so free and total always describe the same limit. */
export function withKeeperMemory(
  c: Computer,
  list: KeeperList | undefined = keeperList()
): Computer {
  if (!list) return c
  const read = (limit: Limit) => {
    const free = list.free[limit]
    const total = list.total[limit]
    return free != null && total != null ? usage(free, total) : undefined
  }
  const host = read('windows memory')
  const own = read('memory')
  if (!host && !own) return c
  const windows = host ?? c.windows
  const guest = (wsl || native || host) && own ? { ...c.wsl, ...own } : c.wsl
  const local = guest ?? own ?? (host ? undefined : c.memory)
  const memory = native
    ? (windows ?? local)
    : (percent(windows) ?? -1) > (percent(local) ?? -1)
      ? windows
      : local
  return { ...c, memory, windows, wsl: guest }
}
