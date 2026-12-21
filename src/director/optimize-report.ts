import type { Sample } from './shared'

export type ProgramSize = { name: string; bytes: number; startup?: boolean }
export type Detail = {
  windows: boolean
  installed?: boolean
  recording?: boolean
  capture?: number
  programs?: ProgramSize[]
  startupKnown?: boolean
  allocated?: number
  volume?: string
  compressed?: number
}
export type Reading = { sample?: Sample; detail: Detail }
export type Plan = {
  id: string
  eligible: string[]
  step: string
  ready: boolean
  done?: boolean
  readings: Reading[]
  after?: Reading
  cleanup?: number
  outcome?: string
  issue?: string
  result?: string
}
export const mb = 1000000
const gb = 1000 * mb
export const size = (bytes?: number) =>
  bytes == null
    ? 'Unavailable'
    : bytes >= gb
      ? `${(bytes / gb).toFixed(2)} GB`
      : bytes > 0 && bytes < mb
        ? '<1 MB'
        : `${Math.round(bytes / mb)} MB`
const percent = (n?: number) => (n == null ? 'Unavailable' : `${Math.round(n)}%`)
export function trimPossible({ sample, detail }: Reading) {
  const used = sample?.wsl?.used
  return (
    detail.windows &&
    detail.installed === true &&
    !!detail.volume &&
    used != null &&
    used > 0 &&
    detail.allocated != null &&
    detail.allocated - used >= Math.max(gb, used * 0.2)
  )
}
export function suggestions({ detail: d }: Reading) {
  return {
    recording: d.windows && d.recording === true && d.capture != null && d.capture > 500 * mb,
    startup: d.windows ? d.programs?.filter((p) => p.startup) : undefined,
    large: d.programs?.filter((p) => p.bytes > gb)
  }
}
export function limit({ sample: s }: Reading) {
  if (!s || s.miss.memory || !s.memory) {
    return 'The memory reading is unavailable.'
  }
  const why = s.reason
  if (why === 'limits') {
    const limits = s.limits.filter((l) => !l.stale).sort((a, b) => a.left - b.left)
    return limits.length
      ? `The limit is the plan. ${limits.map((l) => `${l.account} ${l.window} ${percent(l.left)} left`).join(', ')}.`
      : 'Plan readings unavailable.'
  }
  if (why === 'your own limit') {
    return 'The limit is your agent count.'
  }
  if (why === 'disk') {
    return s.miss.disk || !s.disk
      ? 'Disk reading unavailable.'
      : `The limit is disk space, ${size(s.disk.free)} free.`
  }
  if (why === 'processor' || why === 'CPU') {
    return s.miss.cpu || s.cpu == null
      ? 'Processor reading unavailable.'
      : `The limit is the processor, ${percent(s.cpu)} busy.`
  }
  if (!why.includes('memory')) {
    return s.reason
  }
  const guest =
    why === 'Ubuntu memory' ||
    (why === 'memory' && s.wsl && s.windows && s.wsl.free < s.windows.free)
  const ram = guest ? s.wsl : (s.windows ?? s.memory)
  return `The limit is ${guest ? 'Ubuntu ' : s.windows ? 'Windows ' : ''}memory, ${size(ram?.free)} available.`
}
const available = (s?: Sample) => (!s?.miss.memory ? (s?.windows ?? s?.memory) : undefined)
const space = (s?: Sample) => (!s?.miss.disk ? s?.disk : undefined)
export function conclusion(before: Reading, after?: Reading, acted = false) {
  const last = after ?? before
  const note = limit(last)
  if (!acted) {
    return before.sample &&
      available(before.sample) &&
      space(before.sample) &&
      !before.sample.miss.cpu
      ? `Nothing to free. ${note}`
      : note
  }
  if (!after) {
    return 'The second reading is unavailable.'
  }
  const gains: string[] = []
  let compared = 0
  function compare(name: string, a?: number, b?: number) {
    if (a == null || b == null) {
      return
    }
    compared++
    if (b - a >= 100 * mb) {
      gains.push(`${size(b - a)} more ${name}`)
    }
  }
  for (const [label, get] of [
    ['available memory', available],
    ['disk space', space],
    ['available Ubuntu memory', (s?: Sample) => s?.wsl]
  ] as const) {
    const a = get(before.sample),
      b = get(after.sample)
    if (a && b && a.total === b.total && !!before.sample?.windows === !!after.sample?.windows) {
      if (label === 'available memory' && before.sample?.wsl && !before.sample.windows) {
        continue
      }
      compare(label, a.free, b.free)
    }
  }
  if (before.detail.volume && before.detail.volume === after.detail.volume) {
    const a = before.detail.allocated,
      b = after.detail.allocated
    if (a != null && b != null) {
      compared++
      if (a - b >= 100 * mb) {
        gains.push(`Ubuntu’s disk file takes ${size(a - b)} less space`)
      }
    }
  }
  const result = gains.length
    ? gains.join(' · ')
    : !compared
      ? 'No comparable readings'
      : !available(after.sample) || !space(after.sample)
        ? 'No confirmed gain in the available readings'
        : 'Nothing to free'
  return `${result}. ${note}`
}
export function facts({ sample: s, detail: d }: Reading) {
  const ram = available(s)
  const linux = s?.wsl ?? (!d.windows && !s?.miss.memory ? (s?.memory as Sample['wsl']) : undefined)
  const guest = !!s?.wsl
  const load = s?.agents
  const bytes =
    load?.length && load.every((a) => a.memory > 0)
      ? load.reduce((n, a) => n + a.memory, 0)
      : undefined
  const groups: [string, number | undefined][] = [
    ['Agents', bytes],
    ...(d.programs?.length
      ? d.programs
          .slice(0, 3)
          .map(({ name, bytes }): [string, number] => [`Program · ${name}`, bytes])
      : [['Your programs', undefined] as [string, undefined]])
  ]
  if (d.windows) {
    groups.push(['Windows compressed memory', s?.compressed ?? d.compressed])
  }
  if (guest || d.installed || linux?.cache != null) {
    const name = guest || d.windows ? 'Ubuntu' : 'Linux'
    groups.push(
      [
        `${name} programs and system`,
        linux?.cache != null && linux.unused != null
          ? linux.total - linux.unused - linux.cache
          : undefined
      ],
      [`${name} file cache · reusable`, linux?.cache]
    )
  }
  const rows: [string, string][] = [
    ['Room for agents', s && ram && !s.miss.disk && !s.miss.cpu ? String(s.room) : 'Unavailable'],
    [s?.windows ? 'Windows available' : 'Memory available', size(ram?.free)],
    ['Processor busy', percent(!s?.miss.cpu ? s?.cpu : undefined)],
    ['Disk free', size(space(s)?.free)]
  ]
  if (guest || d.installed) {
    rows.push(
      ['Ubuntu available', size(s?.wsl?.free)],
      ['Ubuntu memory already held', size(s?.wslHeld)]
    )
    if (d.windows) {
      rows.push(
        ['Ubuntu disk file allocation', size(d.allocated)],
        ['Used inside Ubuntu', size(s?.wsl?.used)]
      )
    }
  }
  return {
    rows,
    groups: groups
      .sort((a, b) => (b[1] ?? -1) - (a[1] ?? -1))
      .map(([name, n]): [string, string] => [name, size(n)])
  }
}
