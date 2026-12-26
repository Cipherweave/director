import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@director/process-host'
import type { Usage } from '../../shared/agent-map/resources'
let lastIO: { bytes: number; at: number } | undefined
export async function localDiskRate() {
  let bytes = 0
  if (process.platform === 'linux') {
    const stats = await readFile('/proc/diskstats', 'utf8')
    for (const line of stats.trim().split('\n')) {
      const fields = line.trim().split(/\s+/)
      // Whole drives only. Partitions and device mapper rows count the same sectors again.
      if (/^(?:[svh]d[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(fields[2])) {
        bytes += (Number(fields[5]) + Number(fields[9])) * 512
      }
    }
  } else if (process.platform === 'darwin') {
    const result = await runProcess({
      program: '/usr/sbin/ioreg',
      args: ['-r', '-c', 'IOBlockStorageDriver', '-d', '1'],
      timeoutMs: 1500,
      maxOutputBytes: 1024 * 1024
    })
    if (result.code !== 0) {
      return
    }
    for (const match of result.stdout.matchAll(/"Bytes \((?:Read|Write)\)"\s*=\s*(\d+)/g)) {
      bytes += Number(match[1])
    }
  }
  if (!Number.isFinite(bytes) || !bytes) {
    return
  }
  const at = performance.now()
  const previous = lastIO
  lastIO = { bytes, at }
  if (previous && bytes >= previous.bytes && at > previous.at) {
    return (bytes - previous.bytes) / (at - previous.at) / 1000
  }
}
type DiskPoint = { at: number; free: number }
let diskHistory: DiskPoint[] | undefined
export async function diskChange(disk: Usage | undefined, at: number) {
  if (!disk) {
    return
  }
  const path =
    process.env.DIRECTOR_MAP_ROOT && join(process.env.DIRECTOR_MAP_ROOT, 'disk-history.json')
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
