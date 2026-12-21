import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as nodeFs from 'node:fs/promises'
import { stateSaver } from './state-saver'

// Windows: a scanner or another reader can hold the file for a moment, and a rename then fails.
const held = vi.hoisted(() => ({ count: 0, code: 'EPERM', renames: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof nodeFs>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      held.renames++
      if (held.count > 0) {
        held.count--
        throw Object.assign(new Error(`${held.code}: rename`), { code: held.code })
      }
      return real.rename(from, to)
    }
  }
})

const dirs: string[] = []
function place() {
  const dir = mkdtempSync(join(tmpdir(), 'saver-'))
  dirs.push(dir)
  return join(dir, 'director.json')
}
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const settled = async (saver: ReturnType<typeof stateSaver>) => {
  for (let i = 0; i < 20 && saver.owed; i++) {
    await vi.advanceTimersByTimeAsync(1000)
    await saver.idle()
  }
  expect(saver.owed).toBe(false)
}
const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
afterEach(() => {
  vi.useRealTimers()
  held.count = 0
  held.renames = 0
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

describe('stateSaver', () => {
  it('saves the newest state of a burst, and nothing is dropped', async () => {
    fake()
    const path = place()
    let state = 0
    const saver = stateSaver(path, () => JSON.stringify({ state }), { wait: 1000 })
    for (let i = 1; i <= 500; i++) {
      state = i
      saver.request()
    }
    expect(existsSync(path)).toBe(false)
    await settled(saver)
    expect(read(path)).toEqual({ state: 500 })
    state = 501
    saver.request()
    await settled(saver)
    expect(read(path)).toEqual({ state: 501 })
  })

  it('never lets an older write in flight replace a newer one written on closing', async () => {
    fake()
    const path = place()
    let state = 'old'
    const saver = stateSaver(path, () => JSON.stringify({ state }), { wait: 10 })
    saver.request()
    await vi.advanceTimersByTimeAsync(10)
    // The timed write has begun with "old"; the app closes with a newer state before it lands.
    state = 'new'
    const closing = saver.close()
    state = 'mutated after close'
    await closing
    await settled(saver)
    await vi.advanceTimersByTimeAsync(2000)
    expect(read(path)).toEqual({ state: 'new' })
    saver.request()
    await vi.advanceTimersByTimeAsync(2000)
    expect(read(path)).toEqual({ state: 'new' })
  })

  it('keeps a change owed while the file is held, and saves it once it is free', async () => {
    fake()
    const path = place()
    writeFileSync(path, JSON.stringify({ state: 'before' }))
    const failed = vi.fn()
    let state = 'after'
    const saver = stateSaver(path, () => JSON.stringify({ state }), { wait: 100, failed })
    Object.assign(held, { count: 3, code: 'EPERM' })
    saver.request()
    await vi.advanceTimersByTimeAsync(150)
    expect(read(path)).toEqual({ state: 'before' })
    expect(saver.owed).toBe(true)
    state = 'later'
    await settled(saver)
    expect(read(path)).toEqual({ state: 'later' })
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('writes everything at once on closing, also while a file is briefly held', async () => {
    const path = place()
    const saver = stateSaver(path, () => JSON.stringify({ state: 'closing' }), { wait: 60000 })
    Object.assign(held, { count: 2, code: 'EBUSY' })
    saver.request()
    await saver.close()
    expect(read(path)).toEqual({ state: 'closing' })
    expect(saver.owed).toBe(false)
  })

  it('writes nothing when the text is the same as the file it saved', async () => {
    fake()
    const path = place()
    const saver = stateSaver(path, () => JSON.stringify({ same: 1 }), { wait: 100 })
    saver.request()
    await settled(saver)
    const first = held.renames
    for (let i = 0; i < 5; i++) {
      saver.request()
      await settled(saver)
    }
    await saver.close()
    expect(held.renames).toBe(first)
  })

  it('writes at most once per gap, and closing still saves the newest', async () => {
    fake()
    const path = place()
    let state = 0
    const saver = stateSaver(path, () => JSON.stringify({ state }), { wait: 100, gap: 10000 })
    for (let t = 1; t <= 60; t++) {
      state = t
      saver.request()
      await vi.advanceTimersByTimeAsync(1000)
      await saver.idle()
    }
    expect(held.renames).toBeLessThanOrEqual(7)
    expect(held.renames).toBeGreaterThanOrEqual(5)
    state = 99
    saver.request()
    await saver.close()
    expect(read(path)).toEqual({ state: 99 })
  })
})
