import { readFile, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import os from 'node:os'
import { performance } from 'node:perf_hooks'
import type { AgentNode } from '../../shared/agent-map/types'
import type { Metric } from '../../shared/agent-map/shares'
import { percent } from '../../shared/agent-map/resources'
import { agentRegistrationMark, listAgentProcessRoots } from './agent-process-registry'
import {
  lastComputer,
  meminfo,
  readWindowsShares,
  shareHeavy,
  shareJob,
  ubuntuJob
} from './map-computer'
import { readUnixShares } from './unix-shares'
import {
  add,
  appOwner,
  splitShares,
  type Allocation,
  type Owner,
  type ShareReading,
  type ShareRow
} from './share-parts'

const linux = process.platform === 'linux'
const native = process.platform === 'win32'
const windows = native || (linux && /microsoft/i.test(os.release()))

export function metricOf(text: string): Metric {
  if (text === 'memory' || text === 'cpu' || text === 'gpu' || text === 'disk') return text
  throw new Error('Choose memory, CPU, GPU or disk.')
}

export function oncePerSecond<K, V>(read: (key: K) => Promise<V>) {
  const cache = new Map<K, { value: Promise<V>; until: number }>()
  return (key: K) => {
    const current = cache.get(key)
    if (current && current.until > performance.now()) return current.value
    const entry = { value: Promise.resolve().then(() => read(key)), until: Infinity }
    const finished = () => {
      entry.until = performance.now() + 1000
    }
    void entry.value.then(finished, finished)
    cache.set(key, entry)
    return entry.value
  }
}

const snapshot = oncePerSecond(async (metric: Metric) => {
  const mark = agentRegistrationMark()
  let hostWindows = windows
  let reading = await (windows ? readWindowsShares(metric) : readUnixShares(metric, linux)).catch(
    () => undefined
  )
  // In WSL the regular memory meter displays whichever side is fuller.
  // Only a failed look at Windows is no reason to show the other side: the meter does not either.
  if (windows && !native && metric === 'memory' && (reading || !lastComputer()?.windows)) {
    const local = await readFile('/proc/meminfo', 'utf8')
      .then(meminfo)
      .catch(() => undefined)
    if (
      local &&
      (percent(local.ram) ?? -1) >
        (reading?.total && reading.used != null ? (reading.used * 100) / reading.total : -1)
    ) {
      hostWindows = false
      reading = await readUnixShares(metric, true).catch(() => undefined)
    }
  }
  return { reading, mark, hostWindows, at: Date.now() }
})

type Node = Pick<AgentNode, 'id' | 'parent' | 'name' | 'label' | 'helper'> & { callers?: string[] }
export function boardOwner(chat: string | null, board: Node[]): Owner {
  const nodes = new Map(board.map((n) => [n.id, n]))
  let node = chat ? nodes.get(chat) : undefined
  if (!node) return { key: 'shared', name: 'Shared agents' }
  const seen = new Set<string>()
  while (node.helper && node.parent && !seen.has(node.id)) {
    seen.add(node.id)
    const parent = nodes.get(node.parent)
    if (!parent) break
    node = parent
  }
  return { key: 'chat:' + node.id, name: node.label || node.name }
}

function validParent(row: ShareRow, parent: ShareRow) {
  if (!row.birth || !parent.birth) return false
  return (
    /^\d+$/.test(row.birth) &&
    /^\d+$/.test(parent.birth) &&
    BigInt(row.birth) >= BigInt(parent.birth)
  )
}

export function processOwners(rows: ShareRow[], roots: Map<number, Owner>) {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const owners = new Map<number, Owner>()
  for (const row of rows) {
    if (row.pid === undefined) continue
    let current = row
    const seen = new Set<number>()
    while (current.pid !== undefined && !seen.has(current.pid)) {
      const owner = roots.get(current.pid)
      if (owner) {
        owners.set(row.pid, owner)
        break
      }
      seen.add(current.pid)
      const parent = byPid.get(current.ppid)
      if (!parent || !validParent(current, parent)) break
      current = parent
    }
  }
  return owners
}

/** The Windows drive of a path, "c:\\"; none for a folder inside Ubuntu, Linux or macOS. */
export function driveOf(path: string, onWindows = native, inUbuntu = windows && !native) {
  const letter = onWindows
    ? /^[a-z]:\\$/i.exec(win32.parse(path).root)?.[0]
    : inUbuntu
      ? /^\/mnt\/([a-z])(?:\/|$)/i.exec(path)?.[1].concat(':\\')
      : undefined
  return letter?.toLowerCase()
}

async function sameVolume(a: string, b: string) {
  const [one, other] = [driveOf(a), driveOf(b)]
  if (one || other || native) return !!one && one === other
  const [x, y] = await Promise.all([stat(a), stat(b)]).catch(() => [])
  return !!x && !!y && x.dev === y.dev
}

type Drive = { folder: string; free: number; total: number }
/** The meter shows the drive of the project or of Director's own data: its split is of that one. */
async function driveReading(drive: Drive): Promise<ShareReading> {
  const { reading } = await snapshot('disk')
  const same = !!reading?.volume && reading.volume.toLowerCase() === driveOf(drive.folder)
  return { total: drive.total, used: drive.total - drive.free, rows: same ? reading.rows : [] }
}

export async function computerShares(
  metric: Metric,
  board: Node[],
  data?: { path: string; bytes: number },
  drive?: Drive
) {
  const { reading, mark, at, hostWindows } = drive
    ? { reading: await driveReading(drive), mark: 0, at: Date.now(), hostWindows: windows }
    : await snapshot(metric)
  if (!reading?.total || reading.used == null) {
    const last = lastComputer()
    const value =
      last && (metric === 'memory' || metric === 'disk' ? percent(last[metric]) : last[metric])
    // Shares requires a numeric ring value. If the meter itself has no reading, return an error.
    if (!last || value === undefined) throw new Error('This meter has no reading right now.')
    return {
      metric,
      at: last.at,
      percent: value,
      parts: [],
      note:
        metric === 'gpu'
          ? 'This computer did not report GPU use by program.'
          : 'The program reading is unavailable right now.'
    }
  }
  const roots = new Map<number, Owner>()
  if (native || !hostWindows) roots.set(process.pid, appOwner)
  // An Ubuntu process ID belongs to a different namespace than the Windows reader.
  if (hostWindows && !native) {
    for (const row of reading.rows) {
      if (row.pid !== undefined && (row.director || /^director(?:\.exe)?$/i.test(row.name ?? '')))
        roots.set(row.pid, appOwner)
    }
  }
  const guestRoots = new Map<number, Owner>()
  const guestRows = new Map<number, { owner: Owner; value: number }>()
  const guest = new Map<string, Allocation>()
  let missed = 0
  let missedSteps = 0
  if (metric === 'memory' || metric === 'cpu') {
    const listed = listAgentProcessRoots()
    const covered = new Set(listAgentProcessRoots(mark).map(({ pid }) => pid))
    for (const { pid, agentSessionId } of listed) {
      if (!covered.has(pid)) {
        missed++
        continue
      }
      const owner = boardOwner(agentSessionId, board)
      const report = hostWindows ? shareJob(pid, at) : undefined
      if (hostWindows && (ubuntuJob(pid) || !native)) {
        guestRoots.set(pid, owner)
        if (native) roots.set(pid, owner)
        if (!report || !reading.ubuntu) {
          missed++
          continue
        }
        for (const p of report) {
          const value =
            metric === 'memory'
              ? p.memory
              : (p.cpu / os.availableParallelism()) * (reading.factor ?? 1)
          const existing = guestRows.get(p.pid)
          if (!existing || p.pid === pid) guestRows.set(p.pid, { owner, value })
        }
      } else {
        roots.set(pid, owner)
        if ((native && !report) || !reading.rows.some((row) => row.pid === pid)) missed++
      }
    }
    for (const step of shareHeavy(at)) {
      const node = board.find((n) => step.owner && n.callers?.includes(step.owner))
      if (!node || step.waiting) continue
      const owner = boardOwner(node.id, board)
      if (!step.ubuntu || !hostWindows) roots.set(step.pid, owner)
      else if (metric === 'memory' && step.memory && reading.ubuntu) {
        guestRows.set(step.pid, { owner, value: step.memory })
      } else {
        missedSteps++
      }
    }
    for (const [pid, { owner, value }] of guestRows) add(guest, guestRoots.get(pid) ?? owner, value)
  }
  return splitShares(metric, reading, {
    at,
    system: hostWindows ? 'Windows' : linux ? 'Linux' : 'macOS',
    owners: processOwners(reading.rows, roots),
    guests: [...guest.values()],
    missed,
    missedSteps,
    data: drive && data && (await sameVolume(data.path, drive.folder)) ? data.bytes : undefined
  })
}
