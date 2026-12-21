import { describe, expect, it } from 'vitest'
import { jobList, jobRows, meminfo, reportJob, ubuntuMemory } from './map-computer'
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
        cpu: 78.4,
        gpu: 48,
        gpus: [48, 21, 0],
        free: 4.6 * 2 ** 30,
        total: 24 * 2 ** 30,
        standby: 3 * 2 ** 30,
        zero: 2 ** 30,
        diskFree: 10 * 2 ** 30,
        diskTotal: 500 * 2 ** 30,
        diskMBps: 3.5
      })
    )
    expect(r.cpu).toBe(78.4)
    expect(r.gpu).toBe(48)
    expect(r.gpus).toEqual([48, 21, 0])
    expect(r.ram).toEqual({ free: 4.6 * 2 ** 30, total: 24 * 2 ** 30 })
  })
  it('reads one adapter (PowerShell writes a lone number) and clamps what Windows over-reports', () => {
    expect(windowsReading('{"cpu":104.2,"gpu":31,"gpus":31}')).toMatchObject({
      cpu: 100,
      gpu: 31,
      gpus: [31]
    })
    expect(windowsReading('{"cpu":null,"gpu":null,"gpus":null}')).toMatchObject({
      cpu: undefined,
      gpu: undefined,
      gpus: undefined
    })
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
    expect(meminfo(text)).toEqual({
      ram: { total: 10240000, free: 6144000 },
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

describe('counter worker restarts', () => {
  it('waits longer after every failure, up to five minutes, instead of relaunching every 3 s', async () => {
    const { retryDelay } = await import('./map-computer')
    expect([0, 1, 2, 3].map(retryDelay)).toEqual([3000, 6000, 12000, 24000])
    expect(retryDelay(50)).toBeLessThanOrEqual(300000)
  })
})
