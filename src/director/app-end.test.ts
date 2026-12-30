import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ exit: vi.fn(), box: vi.fn(), on: vi.fn() }))
vi.mock('electron', () => ({
  app: { exit: electron.exit, on: electron.on, setPath: vi.fn() },
  dialog: { showErrorBox: electron.box },
  crashReporter: { start: vi.fn() },
  powerMonitor: { on: vi.fn() }
}))
const life = vi.hoisted(() => ({
  closing: vi.fn(),
  isClosing: vi.fn(() => false),
  follow: vi.fn(),
  trouble: vi.fn()
}))
vi.mock('./signals', () => ({ critical: vi.fn() }))
const runtime = vi.hoisted(() => ({ root: '/nowhere' }))
vi.mock('./runtime', () => runtime)
vi.mock('./last-run', () => ({ lastRun: () => life, stateOf: vi.fn() }))
import { critical } from './signals'
import { openSaved, watchEnd } from './app-end'
import type { View } from './shared'

let dir = ''
beforeEach(() => {
  vi.clearAllMocks()
  dir = mkdtempSync(join(tmpdir(), 'app-end-'))
  runtime.root = dir
  vi.stubEnv('DIRECTOR_BACKGROUND_LAUNCH', undefined)
  vi.stubEnv('ORCA_BACKGROUND_LAUNCH', undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('says that the saved state cannot be read, ends, and leaves every file as it is', () => {
  const path = join(dir, 'director.json')
  writeFileSync(path, '{"board":{"nodes":[')
  expect(() => openSaved(path)).toThrow()
  expect(electron.box).toHaveBeenCalledTimes(1)
  expect(electron.box.mock.calls[0].join()).toContain(path)
  expect(electron.exit).toHaveBeenCalledWith(1)
  expect(critical).toHaveBeenCalledExactlyOnceWith(
    'state damaged',
    'app-end',
    expect.any(SyntaxError),
    true
  )
  expect(readFileSync(path, 'utf8')).toBe('{"board":{"nodes":[')
  expect(readdirSync(dir)).toEqual(['director.json'])
})
it.each(['DIRECTOR_BACKGROUND_LAUNCH', 'ORCA_BACKGROUND_LAUNCH'])(
  'logs a failed state read and exits without a dialog with %s',
  (flag) => {
    vi.stubEnv(flag, '1')
    const path = join(dir, 'director.json')
    writeFileSync(path, '{"board":{"nodes":[')
    expect(() => openSaved(path)).toThrow()
    expect(electron.box).not.toHaveBeenCalled()
    expect(electron.exit).toHaveBeenCalledWith(1)
    expect(readFileSync(join(dir, 'signals.log'), 'utf8')).toContain(
      'saved state could not be read'
    )
    expect(readFileSync(path, 'utf8')).toBe('{"board":{"nodes":[')
  }
)
it('says nothing on the first start', () => {
  expect(openSaved(join(dir, 'director.json'))).toBeUndefined()
  expect(electron.box).not.toHaveBeenCalled()
  expect(existsSync(join(dir, 'director.json'))).toBe(false)
})
it('saves soon when Windows asks to sign out, and whole when it does', () => {
  const win = Object.assign(new EventEmitter(), { webContents: new EventEmitter() })
  const save = { soon: vi.fn(async () => {}), last: vi.fn(async () => {}) }
  const end = watchEnd({} as View)
  end.follow(win as unknown as BrowserWindow, () => [], save)
  win.emit('query-session-end')
  expect([save.soon.mock.calls.length, save.last.mock.calls.length]).toEqual([1, 0])
  win.emit('session-end')
  expect(save.last).toHaveBeenCalledTimes(1)
  expect(life.closing).toHaveBeenCalledWith('system')
})

it('logs a child crash and keeps its legacy trouble, then stays quiet on shutdown', () => {
  watchEnd({} as View)
  const childGone = electron.on.mock.calls.find(([name]) => name === 'child-process-gone')?.[1]
  expect(childGone).toBeTypeOf('function')
  childGone({}, { type: 'GPU', reason: 'crashed', exitCode: 5 })
  expect(life.trouble).toHaveBeenCalledWith('GPU process: crashed, code 5')
  expect(critical).toHaveBeenCalledExactlyOnceWith('child exited', 'app-end')
  life.isClosing.mockReturnValueOnce(true)
  childGone({}, { type: 'GPU', reason: 'killed', exitCode: 1 })
  expect(critical).toHaveBeenCalledTimes(1)
})
