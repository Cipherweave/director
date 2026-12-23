import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { bare, watchStalls } from './stall-watch'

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
  expect(lines[0]).toMatch(/ stall: main process blocked for 1\d\d\d ms so far, still blocked \| /)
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
    // Wait for the 5 s line; a loaded machine starts the worker late, so poll instead of a fixed wait.
    const read = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
    for (let t = 0; t < 50 && !/still blocked after 5 s/.test(read()); t++) {
      await wait(500)
    }
    const text = read()
    expect(text).toMatch(/ stall: main process blocked for \d+ ms so far, still blocked \| [^\n]+\n/)
    expect(text).toMatch(/ stall: main process still blocked after 5 s( in [^\n]+)?\n/)
  } finally {
    child.kill('SIGKILL')
  }
}, 40000)

/** A main thread that never comes back, ended from outside after `line` is in the log. */
async function frozen(block: string, line: RegExp) {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  const watch = join(__dirname, 'stall-watch.ts')
  const program = `const w = require(${JSON.stringify(watch)}); w.watchStalls(${JSON.stringify(log)})
    w.noteMemory?.(2 * 1073741824, Date.now())
    ${block}
    setTimeout(freeze, 300)`
  const child = spawn(process.execPath, ['--experimental-strip-types', '-e', program], {
    stdio: 'ignore'
  })
  try {
    const read = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
    for (let t = 0; t < 24 && !line.test(read()); t++) {
      await wait(250)
    }
    return read()
  } finally {
    child.kill('SIGKILL')
  }
}

it('has the functions of a busy main thread in the log 2 s into the freeze', async () => {
  const line = /still blocked after 2 s in spin .*\| processor \d{3,} ms, page faults \d+ \| free memory [\d.]+ GB, Ubuntu 2\.0 GB \d+ s ago\n/
  const text = await frozen(
    'function spin() { const end = Date.now() + 60000; while (Date.now() < end) {} }\n function freeze() { spin() }',
    line
  )
  expect(text).toMatch(line)
}, 20000)

it('names who called out when the main thread sits in work outside JavaScript', async () => {
  const line = /after 2 s in work outside JavaScript \| processor \d{1,3} ms, page faults \d+ \| last call out: execSync sleep by .*waitOutside.*\(inside it now\) \| free memory/
  const text = await frozen(
    "function waitOutside() { require('node:child_process').execSync('sleep 30', { timeout: 20000 }) }\n function freeze() { waitOutside() }",
    line
  )
  expect(text).toMatch(line)
  // Nothing of the command but the program's name.
  expect(text).not.toContain('sleep 30')
}, 20000)

it('keeps folders out of the log, also with spaces, brackets and Windows paths', () => {
  expect(bare('    at save (C:\\Users\\Ann Lee\\Program Files (x86)\\app\\main.js:3:9)')).toBe('save (main.js:3:9)')
  expect(bare('    at C:\\Users\\Ann Lee (x)\\app\\main.js:3:9')).toBe('main.js:3:9')
  expect(bare('    at Object.read (/home/ann lee/app/main.js:1:2)')).toBe('Object.read (main.js:1:2)')
})
