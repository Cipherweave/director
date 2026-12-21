import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { appendLine, fileWork, writeLatest } from './file-writer'

const held = vi.hoisted(() => ({ count: 0, code: 'EPERM', attempted: () => {} }))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof Fs>()
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (held.count > 0) {
        held.count--
        held.attempted()
        throw Object.assign(new Error('held'), { code: held.code })
      }
      return real.rename(from, to)
    }
  }
})
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const dirs: string[] = []
async function place() {
  const dir = await mkdtemp(join(tmpdir(), 'file-writer-'))
  dirs.push(dir)
  return join(dir, 'record')
}
afterEach(async () => {
  vi.useRealTimers()
  held.count = 0
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})
it.each(['EPERM', 'EBUSY', 'EACCES'])(
  'retries %s three times without blocking and preserves the newest snapshot',
  async (code) => {
    const path = await place()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const attempts = [deferred(), deferred(), deferred()]
    let count = 0
    Object.assign(held, { count: 3, code, attempted: () => attempts[count++].resolve() })
    const first = writeLatest(path, 'first')
    await attempts[0].promise
    const middle = writeLatest(path, 'middle')
    const newest = writeLatest(path, 'newest')
    for (let i = 0; i < 3; i++) {
      // Move only the retry clock; each attempted rename is an explicit I/O barrier.
      await vi.advanceTimersByTimeAsync(100 * 2 ** i)
      if (i < 2) {
        await attempts[i + 1].promise
      }
    }
    await Promise.all([first, middle, newest])
    expect(count).toBe(3)
    expect(await readFile(path, 'utf8')).toBe('newest')
  }
)
it('keeps all log lines in order across a held rotation', async () => {
  const path = await place()
  await appendLine(path, 'old\n', 1)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const tried = deferred()
  Object.assign(held, { count: 1, code: 'EPERM', attempted: tried.resolve })
  const lines = [
    appendLine(path, 'one\n', 1),
    appendLine(path, 'two\n'),
    appendLine(path, 'three\n')
  ]
  await tried.promise
  await vi.advanceTimersByTimeAsync(100)
  await Promise.all(lines)
  expect(await readFile(`${path}.old`, 'utf8')).toBe('old\n')
  expect(await readFile(path, 'utf8')).toBe('one\ntwo\nthree\n')
})
it('coalesces snapshots behind an in-flight operation and does not strand the queue after an error', async () => {
  const path = await place()
  const release = deferred()
  const first = fileWork(path, () => release.promise)
  const stale = writeLatest(path, 'stale')
  const latest = writeLatest(path, 'latest')
  const read = fileWork(path, async () => {
    expect(await readFile(path, 'utf8')).toBe('latest')
  })
  const failed = fileWork(path, async () => {
    throw new Error('disk full')
  }).catch((e: Error) => e.message)
  const next = writeLatest(path, 'after')
  release.resolve()
  await Promise.all([first, stale, latest, read, next])
  expect(await failed).toBe('disk full')
  expect(await readFile(path, 'utf8')).toBe('after')
})

it('leaves an unchanged file alone, but writes it back when it was changed or removed', async () => {
  const { mkdtempSync, statSync, writeFileSync, rmSync, readFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { writeLatest } = await import('./file-writer')
  const dir = mkdtempSync(join(tmpdir(), 'wl-'))
  const path = join(dir, 'a.json')
  await writeLatest(path, 'one')
  const before = statSync(path).mtimeMs
  await new Promise((r) => setTimeout(r, 30))
  await writeLatest(path, 'one')
  expect(statSync(path).mtimeMs).toBe(before)
  writeFileSync(path, 'xxx')
  await writeLatest(path, 'one')
  expect(readFileSync(path, 'utf8')).toBe('one')
  rmSync(path)
  await writeLatest(path, 'one')
  expect(readFileSync(path, 'utf8')).toBe('one')
  rmSync(dir, { recursive: true, force: true })
})
