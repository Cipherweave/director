import { describe, expect, it } from 'vitest'
import {
  jobList,
  jobRows,
  meminfo,
  reportJob,
  ubuntuMemory,
  withKeeperMemory
} from './map-computer'
import { heldInAll } from './linux-reusable'
import { windowsCounters, windowsReading } from './windows-counters'

describe('the Windows reading', () => {
  it('asks Windows for the counters Task Manager shows', () => {
    // Total utilisation of all processors, and every GPU engine of every adapter.
    expect(windowsCounters).toContain("'Processor Information','% Processor Utility','_Total'")
    expect(windowsCounters).toContain("PerformanceCounterCategory('GPU Engine')")
    expect(windowsCounters).toContain("['Utilization Percentage']")
    // Averaged from the previous reading to this one, not an instant.
    expect(windowsCounters).toContain('$pc.NextValue()')
    expect(windowsCounters).toContain('ComputeCounterValue($last[$k].Sample,$now[$k].Sample)')
  })
  it('takes the busiest adapter as GPU and keeps the others', () => {
    const r = windowsReading(
      JSON.stringify({
        cpu: 50.5,
        gpu: 40,
        gpus: [40, 20, 0],
        free: 8 * 2 ** 30,
        total: 32 * 2 ** 30,
        standby: 3 * 2 ** 30,
        zero: 2 ** 30,
        diskFree: 10 * 2 ** 30,
        diskTotal: 500 * 2 ** 30,
        diskMBps: 3.5
      })
    )
    expect(r.cpu).toBe(50.5)
    expect(r.gpu).toBe(40)
    expect(r.gpus).toEqual([40, 20, 0])
    expect(r.ram).toEqual({ free: 8 * 2 ** 30, total: 32 * 2 ** 30 })
  })
  it('reads one adapter (PowerShell writes a lone number) and clamps what Windows over-reports', () => {
    expect(windowsReading('{"cpu":110,"gpu":30,"gpus":30}')).toMatchObject({
      cpu: 100,
      gpu: 30,
      gpus: [30]
    })
    expect(windowsReading('{"cpu":null,"gpu":null,"gpus":null}')).toMatchObject({
      cpu: undefined,
      gpu: undefined,
      gpus: undefined
    })
  })
})

describe('the graphics card on Windows', () => {
  it('its temperature comes with the Windows reading: the busiest card, never an old card or none', () => {
    const read = (nvidia: unknown, gpu: unknown = 40) =>
      windowsReading(JSON.stringify({ gpu, gpus: [40, 20], nvidia }))
    expect(read('10, 30\r\n50, 60\r\n')).toMatchObject({ gpu: 40, gpuTemperature: 60 })
    expect(read('50, 60\r\n', null)).toMatchObject({ gpu: 50, gpuTemperature: 60 })
    expect(read(null)).toMatchObject({ gpu: 40, gpuTemperature: undefined })
    expect(read('50, [N/A]')).toMatchObject({ gpu: 40, gpuTemperature: undefined })
  })
  it('the tool is started inside the reader, beside its answers: the app and the other meters never wait', () => {
    const side = windowsCounters.indexOf('AddScript({param($nv)')
    const begun = windowsCounters.indexOf('$side.BeginInvoke()')
    const start = windowsCounters.indexOf('ProcessStartInfo $exe,')
    expect(side).toBeGreaterThan(0)
    expect(start).toBeGreaterThan(side)
    expect(begun).toBeGreaterThan(start)
    // Only from its own two places: a program of that name in the present folder is never started.
    expect(windowsCounters).toContain("[Environment]::SystemDirectory+'\\nvidia-smi.exe'")
    expect(windowsCounters.match(/nvidia-smi/g)).toHaveLength(2)
  })
})

describe('what a session reports about its processes', () => {
  it('reads the list and still reads the count from every form of the line', () => {
    const line = JSON.stringify({
      tasks: 2,
      jobs: [{ pid: 7, ppid: 3, start: 9, cmd: 'codex exec x' }, { pid: 'x' }]
    })
    expect(jobList(line)).toEqual([{ pid: 7, ppid: 3, start: 9, cmd: 'codex exec x' }])
    expect(reportJob(1, line)).toBe(2)
    // Older helpers and Windows mode send no list: that is "no list", never "an empty list".
    expect(jobList('3')).toBeUndefined()
    expect(jobList('{"tasks":1,"processes":[]}')).toBeUndefined()
    expect(reportJob(1, '3')).toBe(3)
  })
})

describe('memory of Ubuntu inside Windows', () => {
  it('reads what is available, and the part of it that is only cache', () => {
    const text = 'MemTotal:  10000 kB\nMemFree:  1000 kB\nMemAvailable:  6000 kB\n'
    // `unused` is what nothing holds at all: the rest of the free memory is cache (`held`).
    expect(meminfo(text)).toEqual({
      ram: { total: 10240000, free: 6144000, unused: 1024000 },
      held: 5120000
    })
    expect(meminfo('nothing')).toBeUndefined()
  })
  it("takes the numbers of a session's host, and forgets them when they get old", () => {
    const line = JSON.stringify({
      tasks: 1,
      processes: [{ pid: 5, memory: 100, cpu: 2 }, { pid: 'x' }],
      ubuntu: { free: 600, total: 1000, unused: 100 }
    })
    expect(reportJob(9, line)).toBe(1)
    expect(jobRows.get(9)).toEqual([{ pid: 5, memory: 100, cpu: 2 }])
    expect(ubuntuMemory()).toMatchObject({ ram: { free: 600, total: 1000 }, held: 500 })
    expect(ubuntuMemory(Date.now() + 31000)).toBeUndefined()
  })
})

describe('what Ubuntu holds of Windows', () => {
  const gib = 1024 ** 3
  // Ubuntu's machine takes 9.6 GB, and most of what it may take is free in there.
  const inside = { ram: { free: 6.5 * gib, total: 11 * gib }, held: 3.5 * gib }
  const win = (free: number, ubuntu?: number) => ({ ubuntu, ram: { free, total: 24 * gib } })
  it('counts what programs in Ubuntu gave back too, as far as its machine shows it', () => {
    expect(heldInAll(inside, win(4 * gib, 9.6 * gib))! / gib).toBeCloseTo(4.6, 2)
    // A machine at its full size holds everything that is free in Ubuntu, and never more.
    expect(heldInAll(inside, win(4 * gib, 12 * gib))).toBe(inside.ram.free)
  })
  it('counts the cache alone when the machine is small, not known, or Windows is low', () => {
    const cases = [win(4 * gib, 5 * gib), win(4 * gib), win(1.4 * gib, 11 * gib), {}]
    expect(cases.map((w) => heldInAll(inside, w))).toEqual(cases.map(() => inside.held))
    expect(heldInAll(undefined, win(4 * gib, 9 * gib))).toBeUndefined()
  })
  it('reads the size of the machine from the Windows line, and nothing else for it', () => {
    const of = (ubuntu: unknown) => windowsReading(JSON.stringify({ ubuntu })).ubuntu
    expect([5e9, null, 0, -1, 'x'].map(of)).toEqual([5e9, ...Array(4).fill(undefined)])
  })
})

describe('counter worker restarts', () => {
  it('waits longer after every failure, up to five minutes, instead of relaunching every 3 s', async () => {
    const { retryDelay } = await import('./map-computer')
    expect([0, 1, 2, 3].map(retryDelay)).toEqual([3000, 6000, 12000, 24000])
    expect(retryDelay(50)).toBeLessThanOrEqual(300000)
  })
})

it('uses a keeper memory pair as a unit and falls back to the app reading', () => {
  const c = { at: 1, memory: { free: 80, total: 100 }, agents: [], limits: [] }
  const list = { at: 2, rows: [], free: { memory: 30 }, total: { memory: 50 } }
  expect(withKeeperMemory(c, list).memory).toEqual({ free: 30, total: 50 })
  expect(withKeeperMemory(c, { ...list, total: {} }).memory).toEqual(c.memory)
  expect(withKeeperMemory(c)).toBe(c)
})

it('keeps Windows physical and Ubuntu memory separate from Windows commit', () => {
  const c = {
    at: 1,
    memory: { free: 80, total: 100 },
    windows: { free: 80, total: 100 },
    wsl: { free: 40, total: 80, cache: 12 },
    agents: [],
    limits: []
  }
  const list = {
    at: 2,
    rows: [],
    free: { 'windows memory': 40, 'windows promise': 1, memory: 20 },
    total: { 'windows memory': 100, 'windows promise': 200, memory: 80 }
  }
  expect(withKeeperMemory(c, list)).toMatchObject({
    windows: { free: 40, total: 100 },
    wsl: { free: 20, total: 80, cache: 12 }
  })
})
