import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { watchStalls } from './stall-watch'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function blockOnPurpose(ms: number) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    // The main thread does nothing else for this long.
  }
}

it('writes when a block starts and, when it ends, the function that blocked the main thread', async () => {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  const stop = watchStalls(log)
  await wait(1500)
  expect(existsSync(log)).toBe(false)
  blockOnPurpose(1500)
  await wait(600)
  stop()
  const lines = readFileSync(log, 'utf8').trim().split('\n')
  expect(lines).toHaveLength(2)
  expect(lines[0]).toMatch(/ stall: main process blocked for 1\d\d\d ms so far, still blocked$/)
  expect(lines[1]).toMatch(/ stall: main process blocked 1[45]\d\d ms in blockOnPurpose /)
}, 10000)

it('has the freeze in the log while it lasts, so an app ended from outside during it still left it', async () => {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  const watch = join(__dirname, 'stall-watch.ts')
  // A main thread that never comes back: the program is ended from outside while it is blocked.
  const program = `require(${JSON.stringify(watch)}).watchStalls(${JSON.stringify(log)})
    setTimeout(() => { const end = Date.now() + 60000; while (Date.now() < end) {} }, 300)`
  const child = spawn(process.execPath, ['--experimental-strip-types', '-e', program], {
    stdio: 'ignore'
  })
  try {
    await wait(7000)
    const text = existsSync(log) ? readFileSync(log, 'utf8') : ''
    expect(text).toMatch(/ stall: main process blocked for 1\d\d\d ms so far, still blocked\n/)
    expect(text).toMatch(/ stall: main process still blocked after 5 s( in [^\n]+)?\n/)
  } finally {
    child.kill('SIGKILL')
  }
}, 15000)
