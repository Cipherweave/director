import { readdir, readFile, readlink, statfs } from 'node:fs/promises'
import os from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { runProcess } from '@director/process-host'
import type { Metric } from '../../shared/agent-map/shares'
import { executableBasename } from './process-index'
import { parseLinuxMemory } from './linux-reusable'
import { collectHostMemory } from './host-memory'
import type { ShareReading, ShareRow } from './share-parts'

type Point = ShareRow & { ticks: number }
export function linuxPoint(pid: number, stat: string): Point | undefined {
  const fields = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/)
  const ticks = Number(fields[11]) + Number(fields[12])
  if (!fields[19] || !Number.isFinite(ticks) || fields[0] === 'Z') return
  return { pid, ppid: Number(fields[1]), birth: fields[19], ticks }
}

async function linuxRows(memory: boolean) {
  const ids = (await readdir('/proc')).filter((id) => /^\d+$/.test(id))
  const rows: Point[] = []
  for (let i = 0; i < ids.length; i += 32) {
    const batch = await Promise.all(
      ids.slice(i, i + 32).map(async (id) => {
        const dir = '/proc/' + id
        try {
          const row = linuxPoint(Number(id), await readFile(dir + '/stat', 'utf8'))
          if (!row) return
          if (memory) {
            const status = await readFile(dir + '/status', 'utf8')
            const match = /^VmRSS:\s+(\d+) kB/m.exec(status)
            if (match) row.value = Number(match[1]) * 1024
          }
          return row
        } catch {
          return undefined
        }
      })
    )
    for (const row of batch) if (row) rows.push(row)
  }
  return rows
}

async function linuxMemoryRows() {
  const rows = await linuxRows(true)
  // Limit rollup reads: they walk page tables. RSS only decides which processes to examine.
  const largest = rows
    .filter((p) => p.value)
    .sort((a, b) => b.value! - a.value!)
    .slice(0, 32)
  for (const row of rows) delete row.value
  for (let i = 0; i < largest.length; i += 8) {
    await Promise.all(
      largest.slice(i, i + 8).map(async (row) => {
        const dir = '/proc/' + row.pid
        try {
          const stat = await readFile(dir + '/smaps_rollup', 'utf8')
          const match = /^Pss:\s+(\d+) kB/m.exec(stat)
          const current = linuxPoint(row.pid!, await readFile(dir + '/stat', 'utf8'))
          if (match && current?.birth === row.birth) row.value = Number(match[1]) * 1024
        } catch {}
      })
    )
  }
  await linuxNames(rows)
  return rows
}

export function macRows(text: string): Point[] {
  return text.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.{24})\s+(\S+)\s+(\d+)\s+(.+)$/.exec(line)
    if (!match) return []
    const [, pid, ppid, started, time, rss, name] = match
    const fields = time.split(/[-:]/).map(Number)
    const ticks = fields.reverse().reduce((sum, n, i) => sum + n * [1, 60, 3600, 86400][i], 0)
    const birth = Date.parse(started) / 1000
    return Number.isFinite(ticks) && Number.isFinite(birth)
      ? [
          {
            pid: Number(pid),
            ppid: Number(ppid),
            birth: String(birth),
            name: executableBasename(name),
            ticks,
            value: Number(rss) * 1024
          }
        ]
      : []
  })
}

async function psRows() {
  const r = await runProcess({
    program: '/bin/ps',
    args: ['-axo', 'pid=,ppid=,lstart=,time=,rss=,ucomm='],
    timeoutMs: 1500,
    maxOutputBytes: 1024 * 1024,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
  })
  if (r.code !== 0 || r.timedOut || r.outputTruncated) throw new Error('Could not read processes.')
  return macRows(r.stdout)
}

export function cpuRows(before: Point[], after: Point[], ticks: number): ShareRow[] {
  const old = new Map(before.map((row) => [row.pid, row]))
  return after.map(({ ticks: current, ...row }) => {
    const last = old.get(row.pid)
    return {
      ...row,
      value:
        last && row.birth === last.birth && current >= last.ticks
          ? ((current - last.ticks) * 100) / ticks
          : undefined
    }
  })
}

async function linuxTicks() {
  const line = (await readFile('/proc/stat', 'utf8')).split('\n', 1)[0]
  const fields = line.trim().split(/\s+/).slice(1, 9).map(Number)
  return { total: fields.reduce((a, b) => a + b, 0), idle: fields[3] + fields[4] }
}
function macTicks() {
  return os.cpus().reduce(
    ({ total, idle }, { times }) => ({
      total: total + Object.values(times).reduce((a, b) => a + b, 0),
      idle: idle + times.idle
    }),
    { total: 0, idle: 0 }
  )
}

async function linuxNames(rows: ShareRow[]) {
  const named = rows.filter((row) => row.value && row.pid)
  for (let i = 0; i < named.length; i += 32) {
    await Promise.all(
      named.slice(i, i + 32).map(async (row) => {
        const dir = '/proc/' + row.pid
        try {
          const name = executableBasename(
            (await readlink(dir + '/exe')).replace(/ \(deleted\)$/, '')
          )
          const current = linuxPoint(row.pid!, await readFile(dir + '/stat', 'utf8'))
          if (current?.birth === row.birth) row.name = name
        } catch {}
      })
    )
  }
}
export async function readUnixShares(
  metric: Metric,
  linux: boolean
): Promise<ShareReading | undefined> {
  if (metric === 'gpu') return
  if (metric === 'disk') {
    const disk = await statfs(os.homedir())
    return {
      total: disk.blocks * disk.bsize,
      used: (disk.blocks - disk.bavail) * disk.bsize,
      rows: []
    }
  }
  if (metric === 'memory') {
    if (linux) {
      const [ram, rows] = await Promise.all([
        readFile('/proc/meminfo', 'utf8').then(parseLinuxMemory),
        linuxMemoryRows()
      ])
      return (
        ram && {
          total: ram.total,
          used: ram.total - ram.free,
          rows,
          note: 'Shared pages are divided among the processes that use them. Smaller or unreadable processes are included in the remainder.'
        }
      )
    }
    const mac = await collectHostMemory()
    // RSS includes shared pages more than once. Keep it out of the physical-memory breakdown.
    return {
      total: os.totalmem(),
      used: os.totalmem() - (mac?.availableMemory ?? os.freemem()),
      rows: [],
      note: 'macOS does not separate shared memory in the program readings available here.'
    }
  }
  const counts = linux ? linuxTicks : macTicks
  const processes = linux ? () => linuxRows(false) : psRows
  const [a, before] = await Promise.all([counts(), processes()])
  await pause(350)
  const [b, after] = await Promise.all([counts(), processes()])
  const delta = b.total - a.total
  if (!(delta > 0)) return
  const rows = cpuRows(before, after, linux ? delta : delta / 1000)
  if (linux) await linuxNames(rows)
  return { total: 100, used: 100 * (1 - (b.idle - a.idle) / delta), rows }
}
