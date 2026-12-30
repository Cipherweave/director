import type { Metric, Part, Shares } from '../../shared/agent-map/shares'

export type ShareRow = {
  pid?: number
  ppid?: number
  birth?: string
  name?: string
  value?: number
  vm?: boolean
  director?: boolean
}
export type ShareReading = {
  total?: number
  used?: number
  ubuntu?: number
  hypervisor?: number
  factor?: number
  volume?: string
  rows: ShareRow[]
  note?: string
}
export type Owner = { key: string; name: string }
export type Allocation = Owner & { value: number }
type Chunk = Owner & { kind: Part['kind']; value: number; parts?: Chunk[]; note?: string }

export const appOwner = { key: 'app', name: 'Director app' }
const positive = (n?: number): n is number => Number.isFinite(n) && n! > 0
const sum = (items: { value: number }[]) => items.reduce((n, p) => n + p.value, 0)
const order = (a: Chunk, b: Chunk) => b.value - a.value || a.key.localeCompare(b.key)

export function add(map: Map<string, Allocation>, owner: Owner, value: number) {
  const previous = map.get(owner.key)
  map.set(owner.key, { ...owner, value: (previous?.value ?? 0) + value })
}

const aliases: Record<string, string> = {
  chrome: 'Google Chrome',
  chromium: 'Chromium',
  msedge: 'Microsoft Edge',
  firefox: 'Firefox',
  explorer: 'Windows Explorer',
  claude: 'Claude',
  codex: 'Codex',
  dwm: 'Windows desktop',
  msmpeng: 'Windows Defender',
  code: 'Visual Studio Code'
}
function program(name: string) {
  const clean = name.trim().slice(0, 100)
  const label = Object.hasOwn(aliases, clean.toLowerCase()) ? aliases[clean.toLowerCase()] : clean
  return { key: 'program:' + label.toLowerCase(), name: label }
}

function part(chunk: Chunk, total: number, bytes: boolean): Part {
  const { key, name, kind, value, parts, note } = chunk
  return {
    key,
    name,
    kind,
    percent: (value * 100) / total,
    ...(bytes ? { bytes: value } : {}),
    ...(parts ? { parts: parts.map((p) => part(p, total, bytes)) } : {}),
    ...(note ? { note } : {})
  }
}

export function splitShares(
  metric: Metric,
  reading: ShareReading,
  options: {
    at: number
    system: string
    owners?: Map<number, Owner>
    guests?: Allocation[]
    missed?: number
    data?: number
    missedSteps?: number
  }
): Shares | undefined {
  const { total, used, ubuntu, rows } = reading
  if (!positive(total) || typeof used !== 'number' || !Number.isFinite(used) || used < 0) return
  const top = Math.min(used, total)
  const answer: Shares = { metric, at: options.at, percent: (top * 100) / total, parts: [] }
  if (!rows.length && metric !== 'disk') {
    return {
      ...answer,
      note: reading.note ?? 'The computer did not report which programs used this resource.'
    }
  }
  const groups = new Map<string, Allocation>()
  const director = new Map<string, Allocation>()
  if (positive(options.data)) add(director, appOwner, options.data)
  let unnamed = 0
  for (const { value, pid, name, vm } of rows) {
    if (
      !positive(value) ||
      vm ||
      (metric === 'memory' && /^memory ?compression$/i.test(name ?? ''))
    )
      continue
    const owner = pid === undefined ? undefined : options.owners?.get(pid)
    if (owner) add(director, owner, value)
    else if (name) add(groups, program(name), value)
    else unnamed += value
  }
  const parts: Chunk[] = Array.from(groups.values(), (p) => ({ ...p, kind: 'program' }))
  const vmBudget = positive(ubuntu) ? Math.min(ubuntu, top) : 0
  const guests = options.guests ?? []
  const guestTotal = sum(guests)
  const guestFactor = guestTotal > vmBudget ? vmBudget / guestTotal : 1
  let hostFactor = 1
  const hostTotal = sum(parts) + sum([...director.values()]) + unnamed
  if (hostTotal > top - vmBudget) hostFactor = (top - vmBudget) / hostTotal
  for (const p of parts) p.value *= hostFactor
  for (const p of director.values()) p.value *= hostFactor
  for (const p of guests) add(director, p, p.value * guestFactor)
  if (vmBudget > guestTotal * guestFactor) {
    parts.push({
      key: 'ubuntu',
      name: 'Ubuntu',
      kind: 'program',
      value: vmBudget - guestTotal * guestFactor
    })
  }
  const grouped = parts.sort(order)
  let slots = 7 - Number(grouped.some((p) => p.key === 'ubuntu'))
  const named = grouped.filter(
    (p) =>
      p.value > 0 &&
      (metric === 'disk' || p.key === 'ubuntu' || (p.value >= total * 0.02 && slots-- > 0))
  )
  const other = sum(grouped.filter((p) => !named.includes(p)))
  if (other > 0) named.push({ key: 'other', name: 'Other programs', kind: 'rest', value: other })
  const children: Chunk[] = [...director.values()]
    .filter((p) => p.value > 0)
    .map((p): Chunk => ({ ...p, kind: 'program' }))
    .sort(order)
  const directorValue = sum(children)
  const notes = []
  if (options.missed)
    notes.push(
      `${options.missed} ${options.missed === 1 ? 'agent could' : 'agents could'} not be measured.`
    )
  if (options.missedSteps)
    notes.push('Some Ubuntu tests or builds could not be measured separately.')
  if (guestFactor < 1 && vmBudget > 0)
    notes.push(
      'Ubuntu agent shares were reduced in proportion to fit the amount the host measured.'
    )
  if (directorValue > 0) {
    const inner = metric === 'memory' || metric === 'cpu'
    if (!inner)
      notes.push(
        `There is no ${metric === 'gpu' ? 'GPU' : 'disk'} reading for individual managers.`
      )
    named.push({
      key: 'director',
      name: 'Director',
      kind: 'director',
      value: directorValue,
      parts: inner ? children : undefined,
      note: notes.join(' ') || undefined
    })
  } else if (notes.length) {
    answer.note = notes.join(' ')
  }
  const balance = Math.max(0, top - sum(named))
  const system = metric === 'memory' ? Math.max(0, balance - unnamed * hostFactor) : 0
  if (system > 0)
    named.push({
      key: 'system',
      name: options.system + ' and shared memory',
      kind: 'system',
      value: system
    })
  if (balance - system > 0)
    named.push({
      key: 'unknown',
      name:
        metric === 'disk'
          ? 'Everything else, not measured'
          : 'Use the computer could not assign to a program',
      kind: 'unknown',
      value: balance - system
    })
  const note = [
    answer.note,
    reading.note,
    hostFactor < 1
      ? 'Program readings were reduced in proportion to fit the total measured at the same time.'
      : undefined
  ]
    .filter(Boolean)
    .join(' ')
  return {
    ...answer,
    parts: named.map((p) => part(p, total, metric === 'disk' || metric === 'memory')),
    ...(note ? { note } : {})
  }
}
