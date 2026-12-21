import { mkdtemp, mkdir, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { editAsync, locateAsync, readListAsync } from './claims-async'
import { locate, readList } from './claims'
import type { Board, Chat } from './shared'

it('resolves links without blocking and still gives a file to only one editor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claims-async-'))
  try {
    const folder = join(root, 'actual')
    await mkdir(folder)
    await symlink(folder, join(root, 'alias'), 'junction')
    const file = join(root, 'alias', 'new.txt')
    expect(await locateAsync(file, root)).toBe(locate(file, root))
    expect(await readListAsync('alias/new.txt, port 5001', root)).toEqual(
      readList('alias/new.txt, port 5001', root)
    )
    const a = { id: 'a', name: 'A', parent: 'director', state: 'Working' } as Chat
    const b = { id: 'b', name: 'B', parent: 'director', state: 'Working' } as Chat
    const board = { nodes: [a, b], areas: [] } as unknown as Board
    expect(await editAsync(() => [board], a, file, root, 100)).toEqual({})
    const other = await editAsync(() => [board], b, join(folder, 'new.txt'), root, 101)
    expect(other.who).toBe('a')
    expect(other.held).toBeTruthy()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
