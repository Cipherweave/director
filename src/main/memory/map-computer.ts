import { readFile, statfs, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { runProcess, spawnProcess } from '@orca/process-host'
import type { Usage, Computer } from '../../shared/agent-map/resources'
import { percent } from '../../shared/agent-map/resources'
import { listAgentProcessRoots, readAgentProcessChat } from './agent-process-registry'
import { enumerateHostProcesses } from './host-process-index'
import { collectSubtree } from './process-index'

const linux = process.platform === 'linux'
const wsl = linux && /microsoft/i.test(os.release())
const script = `
$ErrorActionPreference='Stop'
$total=[double](Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize * 1024
$disk=[IO.DriveInfo]::new('C')
while ($null -ne [Console]::ReadLine()) {
 try {
 $free=[double](Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory).AvailableBytes
 $cpu=(Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter "Name='_Total'").PercentProcessorUtility
 if ($null -eq $cpu){$cpu=(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime}
 [Console]::WriteLine((@{free=$free;total=$total;cpu=$cpu;diskFree=$disk.AvailableFreeSpace;diskTotal=$disk.TotalSize}|ConvertTo-Json -Compress))
 }catch{[Console]::WriteLine('{}')}
}`
type Win = { ram?: Usage; disk?: Usage; cpu?: number }
let worker: ReturnType<typeof spawnProcess> | undefined
let pending: ((v: Win) => void) | undefined
let idle: ReturnType<typeof setTimeout>
let retry = 0
export function closeCounters() {
  const child = worker
  worker = undefined
  clearTimeout(idle)
  pending?.({})
  child?.stdin?.end()
  child?.kill()
}
async function windows(): Promise<Win> {
  if ((!wsl && process.platform !== 'win32') || Date.now() < retry) {
    return {}
  }
  if (!worker) {
    const program = wsl
      ? '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
      : 'powershell.exe'
    const child = spawnProcess({
      program,
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      stdio: ['pipe', 'pipe', 'ignore']
    })
    worker = child
    const fail = () => {
      if (worker === child) {
        retry = Date.now() + 30000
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
          const x = JSON.parse(line)
          pending?.({
            ram: usage(x.free, x.total),
            disk: usage(x.diskFree, x.diskTotal),
            cpu: Number.isFinite(x.cpu) ? Math.max(0, Math.min(100, x.cpu)) : undefined
          })
        } catch {
          fail()
        }
      })
    }
  }
  clearTimeout(idle)
  idle = setTimeout(closeCounters, 8000)
  idle.unref()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      retry = Date.now() + 30000
      closeCounters()
    }, 4200)
    pending = (v) => {
      pending = undefined
      clearTimeout(timer)
      resolve(v)
    }
    worker?.stdin?.write('sample\n')
  })
}
function usage(free: number, total: number) {
  return Number.isFinite(free) && Number.isFinite(total) && free >= 0 && free <= total && total > 0
    ? { free, total }
    : undefined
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
async function memory() {
  if (!linux) {
    return usage(os.freemem(), os.totalmem())
  }
  const m = await readFile('/proc/meminfo', 'utf8')
  return usage(
    Number(m.match(/MemAvailable:\s+(\d+)/)?.[1]) * 1024,
    Number(m.match(/MemTotal:\s+(\d+)/)?.[1]) * 1024
  )
}
let gpuRetry = 0
async function gpu() {
  if (Date.now() < gpuRetry) {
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
        return Math.max(...busy.filter(Number.isFinite))
      }
    }
    const mac = process.platform === 'darwin'
    const program = mac
      ? '/usr/sbin/ioreg'
      : wsl && existsSync('/usr/lib/wsl/lib/nvidia-smi')
        ? '/usr/lib/wsl/lib/nvidia-smi'
        : 'nvidia-smi'
    const r = await runProcess({
      program,
      args: mac
        ? ['-r', '-c', 'IOAccelerator']
        : ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'],
      timeoutMs: 1500,
      maxOutputBytes: 1024 * 1024
    })
    const values = mac
      ? [Number(r.stdout.match(/"Device Utilization %"\s*=\s*(\d+)/)?.[1])]
      : r.stdout.trim().split(/\s+/).filter(Boolean).map(Number)
    if (r.code === 0 && values.some(Number.isFinite)) {
      return Math.max(...values.filter(Number.isFinite))
    }
  } catch {}
  gpuRetry = Date.now() + 60000
}
async function agents() {
  const roots = listAgentProcessRoots()
  if (!roots.length) {
    return []
  }
  const index = await enumerateHostProcesses({ trackCpu: true, withStartTimes: true })
  const seen = new Set<number>()
  return roots
    .map(({ pid, agentSessionId }) => {
      const info = agentSessionId && readAgentProcessChat(agentSessionId)
      const rows = collectSubtree(index, pid, seen, process.platform === 'win32')
        .flatMap((id) => {
          seen.add(id)
          const row = index.byPid.get(id)
          return row ? [{ pid: id, memory: row.memory, cpu: row.cpu }] : []
        })
        .sort((a, b) => b.memory - a.memory)
      return {
        name: info ? info.agent : 'Shared agent',
        memory: rows.reduce((s, p) => s + p.memory, 0),
        cpu: rows.reduce((s, p) => s + p.cpu, 0),
        processes: rows.slice(0, 5)
      }
    })
    .sort((a, b) => b.memory - a.memory)
}
type DiskPoint = { at: number; free: number }
let diskHistory: DiskPoint[] | undefined
async function diskChange(disk: Usage | undefined, at: number) {
  if (!disk) {
    return
  }
  const path = process.env.ORCA_MAP_ROOT && join(process.env.ORCA_MAP_ROOT, 'disk-history.json')
  if (!diskHistory) {
    diskHistory = []
    if (path) {
      try {
        const rows = JSON.parse(await readFile(path, 'utf8'))
        if (Array.isArray(rows)) {
          diskHistory = rows
            .slice(-192)
            .filter((row) => Number.isFinite(row?.at) && Number.isFinite(row?.free))
        }
      } catch {
        /* A first launch has no prior week. */
      }
    }
  }
  diskHistory = diskHistory.filter((p) => at >= p.at && at - p.at < 8 * 86400000)
  if (at - (diskHistory.at(-1)?.at ?? 0) >= 3600000) {
    diskHistory.push({ at, free: disk.free })
    if (path) {
      await writeFile(path, JSON.stringify(diskHistory), { mode: 0o600 }).catch(() => undefined)
    }
  }
  const week = diskHistory.findLast((p) => at - p.at >= 7 * 86400000)
  return week ? disk.free - week.free : undefined
}
export async function computer(): Promise<Computer> {
  const [win, local, load, graphics, tree, volume] = await Promise.all([
    windows().catch((): Win => ({})),
    memory().catch(() => undefined),
    cpu(),
    gpu(),
    agents().catch(() => []),
    wsl || process.platform === 'win32'
      ? undefined
      : statfs(os.homedir())
          .then((d) => usage(d.bavail * d.bsize, d.blocks * d.bsize))
          .catch(() => undefined)
  ])
  const at = Date.now()
  const disk = win.disk ?? volume
  return {
    at,
    windows: win.ram,
    wsl: wsl ? local : undefined,
    memory: (percent(win.ram) ?? -1) > (percent(local) ?? -1) ? win.ram : local,
    disk,
    diskDelta: await diskChange(disk, at),
    cpu: wsl || process.platform === 'win32' ? win.cpu : load,
    gpu: graphics,
    agents: tree,
    limits: []
  }
}
