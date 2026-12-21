import { mkdtemp, rm, readFile } from 'node:fs/promises'
import type * as Fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { lastScreens } from './last-screen'

const sync = vi.hoisted(() => [] as string[])
vi.mock('node:fs', async (original) => {
  const real = await original<typeof Fs>()
  return {
    ...real,
    writeFileSync: (...args: Parameters<typeof real.writeFileSync>) => {
      sync.push('write')
      return real.writeFileSync(...args)
    },
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => {
      sync.push('read')
      return real.readFileSync(...args)
    }
  }
})

it('persists and restores terminal pictures without synchronous main-thread reads or writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'screens-async-'))
  try {
    const pictures = lastScreens(root)
    await Promise.all([pictures.keep('one', 'old'), pictures.keep('one', 'new')])
    expect(await pictures.read('one')).toBe('new')
    expect(await readFile(join(root, 'screens/one.ansi'), 'utf8')).toBe('new')
    expect(sync).toEqual([])
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})
