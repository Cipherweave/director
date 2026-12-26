import { join } from 'node:path'
import { runProcess } from '@director/process-host'
import { readWindowsProcessIdentityTable } from '../main/windows/windows-process-table'
import { lastProcessIndex } from '../main/memory/map-computer'
import { readExecutableNames, enumerateHostProcesses } from '../main/memory/host-process-index'
import {
  buildProcessIndex,
  collectSubtree,
  executableBasename,
  type ProcIndex
} from '../main/memory/process-index'
import { listAgentProcessRoots } from '../main/memory/agent-process-registry'
import { buildWslExecArgs } from '../shared/shell/wsl/wsl-login-shell-command'
import { cli, windows, portable } from './runtime'
import { measure } from './usage'
import { trimPossible, type Reading, type Detail } from './optimize-report'

type WinData = Pick<Detail, 'installed' | 'volume' | 'allocated' | 'recording'> & {
  startup?: string[]
  capture?: number[]
  memory: Record<number, number>
}
function grouped(index: ProcIndex, d?: WinData) {
  const ignore = new Set(
    [process.pid, ...listAgentProcessRoots().map((r) => r.pid)].flatMap((pid) =>
      collectSubtree(index, pid)
    )
  )
  const totals = new Map<string, number>()
  for (const row of index.byPid.values()) {
    const name = executableBasename(row.name)
    if (
      !name ||
      !row.memory ||
      ignore.has(row.pid) ||
      /^(system|registry|memory compression|vmmem(wsl)?|director( dev)?|svchost|idle|secure system)$/i.test(
        name
      )
    ) {
      continue
    }
    totals.set(name, (totals.get(name) ?? 0) + row.memory)
  }
  return [...totals]
    .map(([name, bytes]) => ({
      name,
      bytes,
      startup: d?.startup?.some(
        (app) => executableBasename(app)?.toLowerCase() === name.toLowerCase()
      )
    }))
    .sort((a, b) => b.bytes - a.bytes)
}
async function readHost(args: string[]) {
  const r = await runProcess({
    program: cli,
    args: ['--host', ...args],
    timeoutMs: 12000,
    maxOutputBytes: 1024 * 1024
  })
  if (r.code !== 0 || r.timedOut || r.outputTruncated) {
    throw new Error('Reading unavailable')
  }
  return r.stdout ? JSON.parse(r.stdout) : undefined
}
async function details(): Promise<Detail> {
  if (!windows) {
    const index =
      lastProcessIndex() ?? (await enumerateHostProcesses({ trackCpu: false, withNames: true }))
    await readExecutableNames([...index.byPid.values()])
    return { windows, programs: index.byPid.size ? grouped(index) : undefined }
  }
  const identities = await readWindowsProcessIdentityTable().catch(() => [])
  const ids = identities.map((p) => p.pid).join(',')
  const d: WinData = await readHost(['optimize', ids.length < 30000 ? ids : ''])
  const rows = identities.map((p) => ({ ...p, cpu: 0, memory: d.memory[p.pid] }))
  const table = buildProcessIndex(rows, null, 'working-set')
  const capture = d.capture && [...new Set(d.capture)].reduce((sum, id) => sum + d.memory[id], 0)
  return {
    windows,
    recording: d.recording,
    capture: Number.isFinite(capture) ? capture : undefined,
    compressed: rows.find((p) => /^memory compression$/i.test(p.name))?.memory,
    installed: d.installed,
    allocated: d.allocated,
    volume: d.volume,
    startupKnown: !!d.startup,
    programs: d.memory[process.pid] ? grouped(table, d) : undefined
  }
}
export async function observeComputer(full: boolean): Promise<Reading> {
  const at = Date.now()
  let sample = await measure().catch(() => undefined)
  if (sample && sample.at < at) {
    const wait = Math.max(0, sample.at + 1450 - Date.now())
    await new Promise((resolve) => setTimeout(resolve, wait))
    sample = await measure().catch(() => undefined)
  }
  const detail = full ? await details().catch(() => ({ windows })) : { windows }
  return { sample, detail }
}
export async function trimDisk(before: Reading, current: () => boolean) {
  if (!windows || !trimPossible(before)) {
    return false
  }
  const latest = await observeComputer(true)
  if (!current() || !trimPossible(latest) || latest.detail.volume !== before.detail.volume) {
    return false
  }
  const r = await runProcess({
    program: join(process.env.SystemRoot!, 'System32/wsl.exe'),
    args: buildWslExecArgs('Ubuntu', ['/usr/sbin/fstrim', '-v', '/'], { user: 'root' }),
    timeoutMs: 120000
  })
  return !r.timedOut && r.code === 0
}
export type UpdateFile = { Name: string; Bytes: number; Digest: string }
export async function updates(version?: string, approved?: UpdateFile): Promise<UpdateFile[]> {
  if (!portable || !windows || !version) {
    return []
  }
  const files = await readHost([
    'updates',
    approved ? 'remove' : 'preview',
    version,
    approved ? JSON.stringify(approved) : 'list'
  ])
  return Array.isArray(files) ? files : []
}
