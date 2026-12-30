import { expect, it, vi } from 'vitest'
import {
  boardOwner,
  computerShares,
  driveOf,
  metricOf,
  oncePerSecond,
  processOwners
} from './computer-shares'
import { appOwner, splitShares } from './share-parts'
import { cpuRows, linuxPoint, macRows } from './unix-shares'

const board = [
  { id: 'a', name: 'Lead', parent: null },
  { id: 'b', name: 'Manager', parent: 'a' },
  { id: 'c', name: 'Helper', parent: 'b', helper: 'Worker' },
  { id: 'd', name: 'Test', parent: 'c', helper: 'Process' }
]
const at = 123
const windows = { at, system: 'Windows' }
const sum = (parts: { percent: number }[]) => parts.reduce((n, p) => n + p.percent, 0)

it('groups applications, preserves the disk and GPU note, and totals fractional readings', () => {
  const memory = splitShares(
    'memory',
    {
      total: 303,
      used: 203,
      rows: [
        { name: 'chrome', value: 21 },
        { name: 'Google Chrome', value: 30 },
        ...Array.from({ length: 9 }, (_, i) => ({ name: 'Program ' + i, value: 10 + i })),
        { name: 'Small', value: 2 },
        { name: 'Memory Compression', value: 10 }
      ]
    },
    windows
  )!
  expect(sum(memory.parts)).toBeCloseTo(memory.percent, 12)
  expect(memory.parts.filter((p) => p.kind === 'program')).toHaveLength(7)
  expect(memory.parts.find((p) => p.name === 'Google Chrome')?.bytes).toBe(51)
  expect(memory.parts.find((p) => p.kind === 'rest')?.bytes).toBeGreaterThan(2)
  for (const metric of ['gpu', 'disk'] as const) {
    const r = splitShares(
      metric,
      { total: 100, used: 42.3, rows: [{ pid: 2, name: 'Program', value: 12.1 }] },
      { ...windows, owners: new Map([[2, appOwner]]) }
    )!
    expect(sum(r.parts)).toBeCloseTo(42.3, 12)
    expect(r.parts.find((p) => p.kind === 'director')).toMatchObject({
      note: expect.stringContaining('individual managers')
    })
    expect(r.parts.find((p) => p.kind === 'director')?.parts).toBeUndefined()
  }
})

it('moves Ubuntu agents into Director once and bounds old PSS by the host VM reading', () => {
  const r = splitShares(
    'memory',
    {
      total: 200,
      used: 120,
      ubuntu: 50,
      rows: [
        { vm: true, value: 50 },
        { pid: 1, value: 10 },
        { name: 'Other app', value: 30 }
      ]
    },
    {
      ...windows,
      owners: new Map([[1, appOwner]]),
      missed: 2,
      guests: [
        { ...boardOwner('d', board), value: 60 },
        { ...boardOwner('a', board), value: 15 }
      ]
    }
  )!
  expect(sum(r.parts)).toBeCloseTo(60, 12)
  const director = r.parts.find((p) => p.kind === 'director')!
  expect(director.bytes).toBe(60)
  expect(sum(director.parts!)).toBeCloseTo(director.percent, 12)
  expect(director.parts!.map((p) => [p.name, p.bytes])).toEqual([
    ['Manager', 40],
    ['Director app', 10],
    ['Lead', 10]
  ])
  expect(director.note).toContain('2 agents could not be measured')
  expect(r.parts.some((p) => p.key === 'ubuntu')).toBe(false)
})

it('keeps the rest of the VM and unidentified CPU visible after agent attribution', () => {
  const r = splitShares(
    'cpu',
    { total: 100, used: 60, ubuntu: 20, rows: [{ name: 'Program', value: 22.1 }] },
    { ...windows, guests: [{ ...boardOwner('b', board), value: 4.5 }] }
  )!
  expect(r.parts.find((p) => p.key === 'ubuntu')?.percent).toBeCloseTo(15.5)
  expect(r.parts.find((p) => p.kind === 'unknown')?.percent).toBeCloseTo(17.9)
  expect(sum(r.parts)).toBeCloseTo(60, 12)
})

it('drops an exited process and refuses CPU or ancestry from a reused PID', () => {
  const old = [
    { pid: 1, ppid: 0, birth: '10', ticks: 10 },
    { pid: 2, ppid: 1, birth: '11', ticks: 50 },
    { pid: 3, ppid: 1, birth: '8', ticks: 13 },
    { pid: 4, ppid: 1, birth: '12', ticks: 900 }
  ]
  const now = [
    { pid: 1, ppid: 0, birth: '10', ticks: 12 },
    { pid: 2, ppid: 1, birth: '12', ticks: 500 },
    { pid: 3, ppid: 1, birth: '8', ticks: 18 }
  ]
  const rows = cpuRows(old, now, 400)
  expect(rows.map((r) => r.value)).toEqual([0.5, undefined, 1.25])
  expect([...processOwners(rows, new Map([[1, appOwner]])).keys()]).toEqual([1, 2])
  expect(sum(splitShares('cpu', { total: 100, used: 22.4, rows }, windows)!.parts)).toBeCloseTo(
    22.4,
    12
  )
})

it('parses synthetic Linux and macOS process counters without using command text', () => {
  const tail = ['S', '3', ...Array(9).fill('0'), '33', '11', ...Array(6).fill('0'), '123']
  expect(linuxPoint(4, '4 (a ) b) ' + tail.join(' '))).toEqual({
    pid: 4,
    ppid: 3,
    birth: '123',
    ticks: 44
  })
  expect(macRows(' 9 3 Mon Dec 28 10:00:00 2026 01:02.50 1024 Example')[0]).toMatchObject({
    pid: 9,
    ppid: 3,
    ticks: 62.5,
    name: 'Example',
    value: 1048576
  })
})

it('preserves missing measurements and coalesces late or failed requests', async () => {
  expect(metricOf('memory')).toBe('memory')
  expect(() => metricOf('another')).toThrow()
  expect(splitShares('gpu', { rows: [] }, windows)).toBeUndefined()
  expect(splitShares('gpu', { total: 100, used: 4.5, rows: [] }, windows)).toMatchObject({
    percent: 4.5,
    parts: [],
    note: expect.stringContaining('did not report')
  })
  let finish!: (value: number) => void
  const source = vi.fn(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve
      })
  )
  const read = oncePerSecond(source)
  const first = read('memory')
  expect(read('memory')).toBe(first)
  await Promise.resolve()
  finish(42)
  expect(await first).toBe(42)
  expect(read('memory')).toBe(first)
  expect(source).toHaveBeenCalledTimes(1)
  const fail = oncePerSecond(async () => {
    throw new Error('Unavailable')
  })
  const miss = fail('cpu')
  await expect(miss).rejects.toThrow('Unavailable')
  expect(fail('cpu')).toBe(miss)
})

it('keeps cached disk occupancy separate from the unmeasured remainder', () => {
  const r = splitShares(
    'disk',
    {
      volume: 'C:\\',
      total: 900,
      used: 600,
      rows: [{ name: 'Ubuntu', value: 150 }]
    },
    { ...windows, data: 25 }
  )!
  expect(r.parts.map(({ kind, bytes }) => [kind, bytes])).toEqual([
    ['program', 150],
    ['director', 25],
    ['unknown', 425]
  ])
  expect(sum(r.parts)).toBeCloseTo(r.percent, 12)
})

it('splits the drive that the meter shows, and no other', async () => {
  expect(driveOf('C:\\Users\\me', true, false)).toBe('c:\\')
  expect(driveOf('\\\\wsl.localhost\\Ubuntu\\home', true, false)).toBeUndefined()
  expect(driveOf('/mnt/d/work', false, true)).toBe('d:\\')
  expect(driveOf('/home/me', false, true)).toBeUndefined()
  expect(driveOf('/mnt/d/work', false, false)).toBeUndefined()
  // A folder on the drive of this test: Director's own data there counts, nothing else is guessed.
  const drive = { folder: process.cwd(), free: 200, total: 1000 }
  const shown = await computerShares('disk', [], { path: process.cwd(), bytes: 100 }, drive)
  expect(shown.percent).toBe(80)
  expect(shown.parts.reduce((sum, p) => sum + p.percent, 0)).toBeCloseTo(80, 6)
  expect(shown.parts.find((p) => p.kind === 'director')?.bytes).toBe(100)
}, 30000)
