// Perf contract. Incident: Director froze twice on 2026-12-20 with 11 and 5 agents at work (lane
// K-freeze). Every event of every agent wrote the whole state (about 5 MB) at once on the main
// process. Here a second of events costs at most one write of the state.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { stateSaver } from './state-saver'

let dir = ''
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it('writes the state at most once a second however many events come in', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  dir = mkdtempSync(join(tmpdir(), 'saver-perf-'))
  const path = join(dir, 'director.json')
  let state = 0,
    written = 0
  const saver = stateSaver(path, () => (written++, JSON.stringify({ state })), { wait: 1000 })
  // Two hundred events a second (fifteen busy agents and more), for ten seconds.
  for (let ms = 0; ms < 10000; ms += 10) {
    for (let k = 0; k < 2; k++) {
      state++
      saver.request()
    }
    await vi.advanceTimersByTimeAsync(10)
    await saver.idle()
  }
  for (let i = 0; i < 400 && saver.owed; i++) {
    await vi.advanceTimersByTimeAsync(50)
    await saver.idle()
  }
  expect(written).toBeGreaterThan(0)
  expect(written).toBeLessThanOrEqual(11)
  expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ state })
})
