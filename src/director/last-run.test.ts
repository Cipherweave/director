import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const log: string[] = []
vi.mock('./signals', () => ({ audit: (line: string) => log.push(line), critical: vi.fn() }))
import { critical } from './signals'
import { lastRun, stateOf } from './last-run'
import type { View } from './shared'

const T = new Date(2026, 4, 6, 14, 5).getTime()
let root = ''
let crashes = ''
const start = (at: number, boot = T - 9e6) =>
  lastRun(
    root,
    crashes,
    () => at,
    () => boot
  )
beforeEach(() => {
  vi.useFakeTimers()
  log.length = 0
  vi.mocked(critical).mockClear()
  root = mkdtempSync(join(tmpdir(), 'last-run-'))
  crashes = join(root, 'crashes')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})
const busy = { agents: 4, working: 2, commands: 3 }

describe('why the app ended', async () => {
  it('says nothing on the first start', async () => {
    expect(start(T).ending).toBeUndefined()
    expect(log).toEqual([])
  })
  it('tells an end from outside, with the last sign of life and what was open', async () => {
    const previous = start(T)
    previous.follow(() => busy)
    await vi.advanceTimersByTimeAsync(0)
    await previous.settled()
    const { ending } = start(T + 60000)
    expect(ending).toEqual({
      kind: 'outside',
      at: T,
      text: 'Director was ended from outside at about 14:05. 2 agents were working.'
    })
    expect(log.at(-1)).toContain('open 4, working 2, background commands 3')
  })
  it('tells a crash by the file it left, and a computer that went off by its later start', async () => {
    const previous = start(T)
    previous.follow(() => busy)
    await vi.advanceTimersByTimeAsync(0)
    await previous.settled()
    const between = start(T + 60000, T + 30000)
    expect(between.ending?.kind).toBe('computer')
    // Its own file is written before the next one starts, or it lands on top of that one's.
    await vi.advanceTimersByTimeAsync(0)
    await between.settled()
    mkdirSync(join(crashes, 'reports'), { recursive: true })
    const dump = join(crashes, 'reports', 'a.dmp')
    writeFileSync(dump, '')
    utimesSync(dump, T / 1000 + 5, T / 1000 + 5)
    const next = start(T)
    await vi.advanceTimersByTimeAsync(0)
    await next.settled()
    vi.mocked(critical).mockClear()
    expect(start(T + 60000).ending?.kind).toBe('crash')
    expect(critical).toHaveBeenCalledExactlyOnceWith('main crash', 'last-run')
    // One of an earlier day explains nothing.
    utimesSync(dump, T / 1000 - 9000, T / 1000 - 9000)
    const again = start(T)
    await vi.advanceTimersByTimeAsync(0)
    await again.settled()
    expect(start(T + 60000).ending?.kind).toBe('outside')
  })
  it('keeps the first reason of a normal end, and bothers nobody with it', async () => {
    const run = start(T)
    await run.closing('button')
    run.closing('window')
    run.closing('itself')
    const { ending } = start(T + 60000)
    expect([ending?.kind, ending?.text]).toEqual(['button', ''])
    expect(log.at(-1)).toContain('last run ended')
    expect(critical).not.toHaveBeenCalled()
  })
  it('says it when the app quit without being asked', async () => {
    await start(T).closing('itself')
    expect(start(T + 60000).ending?.text).toBe('Director quit by itself at 14:05.')
  })
  it('keeps the trouble before the end, and beats while it runs', async () => {
    let at = T
    const run = lastRun(
      root,
      crashes,
      () => at,
      () => 0
    )
    run.trouble('GPU process: crashed, code 5')
    await vi.advanceTimersByTimeAsync(0)
    await run.settled()
    at = T + 15000
    await vi.advanceTimersByTimeAsync(15001)
    await run.settled()
    expect(JSON.parse(readFileSync(join(root, 'last-run.json'), 'utf8')).seen).toBe(T + 15000)
    start(T + 60000)
    expect(log.at(-1)).toContain('trouble before it: GPU process: crashed, code 5')
  })
  it('survives a damaged record', async () => {
    writeFileSync(join(root, 'last-run.json'), '{"seen":')
    expect(start(T).ending).toBeUndefined()
  })
  it('counts agents, the working ones, and background commands over all tabs', async () => {
    const tab = (nodes: object[]) => ({ board: { nodes } }) as unknown as View
    expect(
      stateOf([
        tab([
          { state: 'Working' },
          { state: 'Idle' },
          { state: 'Paused' },
          { state: 'Working', archived: true },
          { state: 'Working', helper: 'Process' }
        ]),
        tab([{ state: 'Working' }, { state: 'Working', helper: 'Worker' }])
      ])
    ).toEqual({ agents: 3, working: 2, commands: 2 })
  })
})
