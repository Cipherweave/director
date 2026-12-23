// An install changes no row: the app never ticks one, whatever commit the new build holds.
import type * as Fs from 'node:fs'
import { expect, it, vi } from 'vitest'
import { comeback } from './comeback'
import type { MapCheck } from '../shared/agent-map/types'
import type { View } from './shared'

const COMMIT = 'a1b2c3d4'
vi.mock('node:fs', async (load) => {
  const fs = await load<typeof Fs>()
  // What a packaged build carries beside its program: the commits it holds.
  const identity = JSON.stringify({
    version: '1.0.0',
    commit: 'a1b2c3d4'.padEnd(40, '0'),
    commits: ['a1b2c3d4'.padEnd(40, '0')],
    versions: [],
    dirty: false
  })
  const readFileSync = (path: unknown, ...rest: unknown[]) =>
    String(path).endsWith('build.json')
      ? identity
      : Reflect.apply(fs.readFileSync, fs, [path, ...rest])
  return { ...fs, readFileSync, default: { ...fs, readFileSync } }
})

it('a start after an install of the build that holds a row’s commit leaves the row as it was', async () => {
  const row = (text: string, more: Partial<MapCheck>): MapCheck => ({
    id: text,
    text,
    state: 'open',
    revision: 1,
    created: 1,
    started: 1,
    builtIn: COMMIT,
    checked: 'Tried it',
    ...more
  })
  const finished = row('Same bread recipe for every new stone oven', { ready: true })
  const waiting = row('Waits only for the install', { state: 'doing', waits: 'install' })
  const board = { nodes: [], areas: [{ id: 'a', name: 'A', checks: [finished, waiting] }] }
  const before = structuredClone(finished)
  vi.stubEnv('APP_BUILD_STAMP', 'new-build')
  const view = { board, folder: '/x', available: [] } as unknown as View
  await comeback(
    () => {},
    () => view
  ).open([{ view, host: {} as never }], 'old-build')
  expect(finished).toEqual(before)
  expect([waiting.ready, waiting.state]).toEqual([undefined, 'doing'])
  vi.unstubAllEnvs()
})
