import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { project } from './copies'
import { reserveCopy, startDisk } from './start-disk'

const gib = 1024 ** 3
const volume = (folder: string, free: number) => ({ folder, free, total: 10 * gib, block: 4096 })

it('two simultaneous copies cannot use the same last blocks above the reserve', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'copy-space-'))
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  try {
    git('init', '-q')
    writeFileSync(join(folder, '一 file'), '1')
    git('add', '.')
    git('commit', '-qm', 'demo')
    const from = await project(folder)
    if (!from.copies) {
      throw new Error(from.why)
    }
    const read = async (path: string) => volume(path, 5 * gib + 8192)
    const copy = () => reserveCopy(from, folder, read)
    const both = await Promise.all([copy(), copy()])
    expect(both.filter((r) => r.release)).toHaveLength(1)
    expect(both.find((r) => r.why)?.why).toContain(folder)
    both.forEach((r) => r.release?.())
    const next = await copy()
    expect(next.why).toBeUndefined()
    next.release?.()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

it('checks both the project volume and the app data volume', async () => {
  for (const low of [true, false]) {
    const disk = await startDisk('project', async (path) =>
      volume(path, path.endsWith('project') === low ? gib - 1 : 4 * gib)
    )
    expect(disk?.free).toBe(gib - 1)
    expect(disk?.folder.endsWith('project')).toBe(low)
  }
})
