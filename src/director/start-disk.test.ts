import { expect, it } from 'vitest'
import { startDisk } from './start-disk'

const gib = 1024 ** 3
const volume = (folder: string, free: number) => ({ folder, free, total: 10 * gib, block: 4096 })

it('checks both the project volume and the app data volume', async () => {
  for (const low of [true, false]) {
    const disk = await startDisk('project', async (path) =>
      volume(path, path.endsWith('project') === low ? gib - 1 : 4 * gib)
    )
    expect(disk?.free).toBe(gib - 1)
    expect(disk?.folder.endsWith('project')).toBe(low)
  }
})
