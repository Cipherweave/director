import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { workspace } from './workspace'
import type { BrowserWindow } from 'electron'
import { defaults, type View } from './shared'

const { persist, stop, release } = vi.hoisted(() => ({
  persist: vi.fn(),
  stop: vi.fn(),
  release: vi.fn()
}))
vi.mock('./tab-files', async (original) => ({
  ...(await original<object>()),
  persist,
  observeAgents: () => {},
  executeForTab: () => {}
}))
vi.mock('./controller', () => ({
  controller: (view: View) => ({ view, stop, host: { steppedBy: () => undefined } })
}))
vi.mock('./quota', () => ({ automaticLimits: () => ({ stop: release }) }))
vi.mock('./setup-tab', () => ({ setupTabs: () => ({}) }))
vi.mock(import('./setup'), async (original) => ({
  ...(await original()),
  find: () => new Promise(() => {})
}))
vi.mock(import('./runtime'), async (original) => ({
  ...(await original()),
  root: process.env.DIRECTOR_MAP_ROOT
}))
vi.mock('electron', () => ({}))

it('closes every workspace when the final save runs out of space', () => {
  persist.mockImplementation(() => {
    throw Object.assign(new Error('No space left on device'), { code: 'ENOSPC' })
  })
  const tab = (run: string): View => ({
    board: { run, nodes: [], areas: [] },
    folder: '',
    available: [],
    roles: defaults,
    theme: 'system'
  })
  const desk = workspace(
    { ...tab('one'), others: [tab('two')] },
    join(tmpdir(), `director-shutdown-${process.pid}`),
    {} as BrowserWindow,
    {
      decorate: (view) => view,
      publish: () => {}
    }
  )
  desk.stop()
  expect(stop).toHaveBeenCalledTimes(2)
  expect(release).toHaveBeenCalledOnce()
})
