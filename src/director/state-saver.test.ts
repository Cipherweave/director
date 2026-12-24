import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as nodeFs from 'node:fs/promises'
import { savedState, stateSaver, wholeText } from './state-saver'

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
const board = (name: string) => JSON.stringify({ name, board: { nodes: [] } })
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
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 1000 }
    )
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
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 10 }
    )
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

  it('tries again at once when a file is held for a moment, with the newest state', async () => {
    const path = place()
    writeFileSync(path, JSON.stringify({ state: 'before' }))
    const failed = vi.fn()
    let state = 'after'
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 10, failed }
    )
    Object.assign(held, { count: 3, code: 'EPERM' })
    saver.request()
    await vi.waitFor(() => expect(held.renames).toBeGreaterThan(0), { interval: 5, timeout: 5000 })
    state = 'newest'
    await vi.waitFor(() => expect(saver.owed).toBe(false), { timeout: 3000 })
    expect(read(path)).toEqual({ state: 'newest' })
    expect(failed).not.toHaveBeenCalled()
  })

  it('keeps a change owed while a file is held longer, and saves the newest once free', async () => {
    const path = place()
    writeFileSync(path, JSON.stringify({ state: 'before' }))
    const failed = vi.fn()
    let state = 'after'
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 10, failed }
    )
    Object.assign(held, { count: 14, code: 'EPERM' })
    saver.request()
    await vi.waitFor(() => expect(failed).toHaveBeenCalled(), { timeout: 3000 })
    expect(read(path)).toEqual({ state: 'before' })
    expect(saver.owed).toBe(true)
    state = 'later'
    await vi.waitFor(() => expect(saver.owed).toBe(false), { timeout: 8000 })
    expect(read(path)).toEqual({ state: 'later' })
    expect(failed).toHaveBeenCalledTimes(1)
  })

  it('writes everything at once on closing, also while a file is briefly held', async () => {
    const path = place()
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state: 'closing' })),
      { wait: 60000 }
    )
    Object.assign(held, { count: 2, code: 'EBUSY' })
    saver.request()
    await saver.close()
    expect(read(path)).toEqual({ state: 'closing' })
    expect(saver.owed).toBe(false)
  })

  it('writes nothing when the text is the same as the file it saved', async () => {
    fake()
    const path = place()
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ same: 1 })),
      { wait: 100 }
    )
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
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 100, gap: 10000 }
    )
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

describe('a board save that fails', () => {
  it('says when the state of now is in the file, also after a failed write', async () => {
    const path = place()
    let state = 1
    const failed = vi.fn()
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 10, failed }
    )
    const seen: unknown[] = []
    Object.assign(held, { count: 1, code: 'ENOSPC' })
    void saver.saved().then(() => seen.push(read(path)))
    await vi.waitFor(() => expect(failed).toHaveBeenCalled(), { timeout: 3000 })
    expect(seen).toEqual([])
    state = 2
    await vi.waitFor(() => expect(seen).toEqual([{ state: 2 }]), { timeout: 3000 })
  })
  it('is tried again after a failed flush, without a new request', async () => {
    fake()
    const path = place()
    writeFileSync(path, JSON.stringify({ state: 'before' }))
    let state = 'after'
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 100 }
    )
    saver.request()
    Object.assign(held, { count: 1, code: 'ENOSPC' })
    await expect(saver.flush()).rejects.toThrow('ENOSPC')
    expect(saver.owed).toBe(true)
    state = 'newest'
    await settled(saver)
    expect(read(path)).toEqual({ state: 'newest' })
  })

  it('goes on saving after a whole save in between, and closing writes the newest', async () => {
    const path = place()
    let state = 1
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state })),
      { wait: 20 }
    )
    // Windows says it signs out, and then does not; what is asked for meanwhile is saved after it.
    const whole = saver.flush()
    state = 2
    await Promise.all([saver.saved(), whole])
    expect(read(path)).toEqual({ state: 2 })
    // It fails for good this time: closing tries again.
    state = 3
    Object.assign(held, { count: 1, code: 'ENOSPC' })
    await expect(saver.flush()).rejects.toThrow('ENOSPC')
    state = 4
    await saver.close()
    expect(read(path)).toEqual({ state: 4 })
  })

  it('tells whoever waited when a whole save came first', async () => {
    const path = place()
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state: 1 })),
      { wait: 60000 }
    )
    const waited = saver.saved()
    await saver.flush()
    await waited
    expect(read(path)).toEqual({ state: 1 })
  })

  it('on closing waits for a file that is held for some seconds', { timeout: 30000 }, async () => {
    const path = place()
    const saver = stateSaver(
      wholeText(path, () => JSON.stringify({ state: 'closing' })),
      { wait: 60000 }
    )
    Object.assign(held, { count: 12, code: 'EPERM' })
    saver.request()
    await saver.close()
    expect(read(path)).toEqual({ state: 'closing' })
  })

  it('on closing leaves the newest state where the next start finds it', async () => {
    const path = place()
    writeFileSync(path, board('before'))
    const saver = stateSaver(
      wholeText(path, () => board('newest')),
      { wait: 60000 }
    )
    Object.assign(held, { count: 1, code: 'ENOSPC' })
    saver.request()
    await expect(saver.close()).rejects.toThrow('ENOSPC')
    expect(read(path).name).toBe('before')
    expect(savedState(path).name).toBe('newest')
  })
})

describe('savedState', () => {
  const old = (file: string) => utimesSync(file, new Date(0), new Date(0))
  it('opens the file when the copy beside it is older, cut off or no board', () => {
    const path = place()
    writeFileSync(path, board('file'))
    for (const text of ['{"board":{"nodes":[', '{}']) {
      writeFileSync(`${path}.next`, text)
      expect(savedState(path).name).toBe('file')
    }
    writeFileSync(`${path}.next`, board('stale'))
    old(`${path}.next`)
    expect(savedState(path).name).toBe('file')
  })
  it('opens the copy when there is no file yet, and nothing when there is neither', () => {
    const path = place()
    expect(savedState(path)).toBeUndefined()
    writeFileSync(`${path}.next`, board('first'))
    expect(savedState(path).name).toBe('first')
  })
})
