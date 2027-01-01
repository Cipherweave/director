import { spawn, type ChildProcess } from 'node:child_process'
import type { KeeperLine, KeeperList } from '../../shared/agent-map/keeper'

const limits = ['memory', 'windows memory', 'windows promise'] as const
const kinds = ['agent', 'build'] as const
const sides = ['windows', 'ubuntu', 'unix'] as const
const states = ['waiting', 'starting', 'running', 'stopping', 'recovering'] as const
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)
const number = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const string = (v: unknown): v is string => typeof v === 'string'
const boolean = (v: unknown): v is boolean => typeof v === 'boolean'
const oneOf =
  <T extends string>(values: readonly T[]) =>
  (v: unknown): v is T =>
    values.includes(v as T)

function memory(v: unknown): KeeperList['free'] | undefined {
  // Go encodes an unavailable memory map as null.
  if (v === null) return {}
  if (!object(v)) return
  const result: KeeperList['free'] = {}
  for (const limit of limits) {
    const value = v[limit]
    if (value === undefined) continue
    if (!number(value)) return
    result[limit] = value
  }
  return result
}

function row(v: unknown): KeeperLine | undefined {
  if (!object(v) || !string(v.id) || !v.id || !boolean(v.checked) || !boolean(v.alive)) return
  const { id, checked, alive, kind, side, state, name, owner, since, short, note, unsure } = v
  const fields = [
    [kind, oneOf(kinds)],
    [side, oneOf(sides)],
    [state, oneOf(states)],
    [name, string],
    [owner, string],
    [since, number],
    [short, oneOf(limits)],
    [note, string],
    [unsure, boolean]
  ] as const
  if (fields.some(([value, valid]) => value !== undefined && !valid(value))) return
  const held = v.held === undefined ? undefined : memory(v.held)
  if (v.held !== undefined && !held) return
  return Object.fromEntries(
    Object.entries({
      id,
      checked,
      alive,
      kind,
      side,
      state,
      name,
      owner,
      since,
      short,
      note,
      unsure,
      held
    }).filter(([, value]) => value !== undefined)
  ) as KeeperLine
}

export function readKeeperList(line: string): KeeperList | undefined {
  try {
    const v: unknown = JSON.parse(line)
    if (!object(v) || !number(v.at) || !Array.isArray(v.rows)) return
    const free = memory(v.free)
    const total = memory(v.total)
    if (
      !free ||
      !total ||
      limits.some((k) => free[k] != null && total[k] != null && free[k] > total[k])
    )
      return
    const room: NonNullable<KeeperList['room']> = {}
    const counts = v.room
    if (object(counts)) {
      for (const side of sides) {
        const count = counts[side]
        if (number(count)) room[side] = count as number
      }
    }
    return {
      at: v.at,
      free,
      total,
      rows: v.rows.flatMap((value) => row(value) ?? []),
      ...(Object.keys(room).length && { room })
    }
  } catch {
    return undefined
  }
}

const MAX = 4 * 1024 * 1024
const RETRY = [1000, 2000, 5000, 15000, 30000]

export function keeperReader(open: () => ChildProcess) {
  let active = false
  let child: ChildProcess | undefined
  let latest: KeeperList | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0

  function retry() {
    if (active) timer = setTimeout(startChild, RETRY[Math.min(failures++, RETRY.length - 1)])
  }

  function startChild() {
    let current: ChildProcess
    try {
      child = current = open()
    } catch {
      retry()
      return
    }
    let failed = false
    const line = Buffer.allocUnsafe(MAX)
    let bytes = 0
    const fail = () => {
      if (child !== current || failed) return
      failed = true
      latest = undefined
      clearTimeout(timer)
      current.kill('SIGKILL')
    }
    const watch = () => {
      clearTimeout(timer)
      timer = setTimeout(fail, 5000)
    }
    current
      .once('error', fail)
      .once('exit', fail)
      .once('close', () => {
        if (child !== current) return
        child = undefined
        latest = undefined
        clearTimeout(timer)
        retry()
      })
    current.stdout
      ?.once('end', fail)
      .once('error', fail)
      .on('data', (chunk: Buffer) => {
        for (let from = 0; !failed && child === current && from < chunk.length;) {
          const end = chunk.indexOf(10, from)
          const part = chunk.subarray(from, end < 0 ? chunk.length : end)
          if (bytes + part.length > MAX) {
            fail()
            return
          }
          part.copy(line, bytes)
          bytes += part.length
          // The list before stays until the next is whole. If that never comes, watch() drops it.
          if (end < 0) {
            return
          }
          latest = readKeeperList(line.toString('utf8', 0, bytes))
          if (!latest) {
            fail()
            return
          }
          bytes = 0
          from = end + 1
          watch()
        }
      })
    watch()
  }

  return {
    list: () => latest,
    start() {
      if (active) return
      active = true
      startChild()
    },
    stop() {
      active = false
      clearTimeout(timer)
      latest = undefined
      const current = child
      child = undefined
      current?.kill('SIGKILL')
    }
  }
}

let reader: ReturnType<typeof keeperReader> | undefined
export function startKeeperReader(program: string) {
  reader ??= keeperReader(() =>
    spawn(program, ['--keepers'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true
    })
  )
  reader.start()
}
export const keeperList = () => reader?.list()
export const stopKeeperReader = () => reader?.stop()
