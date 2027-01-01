import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { job, jobs } from './job-marks'
import { bare, FALL, safe, STEADY, watchStalls, windowState } from './stall-watch'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function blockOnPurpose(ms: number) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    // The main thread does nothing else for this long.
  }
}

it('knows when the memory of the app was emptied, and not when it only shrinks a little', () => {
  const fallOf = new Function(`${FALL}\nreturn fallOf`)() as (had: number, now: number) => boolean
  const mb = 1048576
  expect(fallOf(250 * mb, 12 * mb)).toBe(true)
  expect(fallOf(600 * mb, 290 * mb)).toBe(true)
  expect(fallOf(250 * mb, 180 * mb)).toBe(false)
  expect(fallOf(90 * mb, 10 * mb)).toBe(false)
  expect(fallOf(12 * mb, 250 * mb)).toBe(false)
})

/** The lines of the standstills that are over. On a busy computer the watcher writes them later. */
async function standstills(log: string, count: number) {
  for (let i = 0; ; i++) {
    const text = existsSync(log) ? readFileSync(log, 'utf8') : ''
    const lines = text.split('\n').filter((line) => / blocked \d+ ms in /.test(line))
    if (lines.length >= count || i === 40) {
      return lines
    }
    await wait(100)
  }
}

it('writes when a block starts and, when it ends, the function that blocked the main thread', async () => {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  const stop = watchStalls(log)
  windowState('minimised')
  await wait(1500)
  expect(existsSync(log)).toBe(false)
  blockOnPurpose(1500)
  await standstills(log, 1)
  stop()
  const logLines = readFileSync(log, 'utf8').trim().split('\n')
  // A loaded worker can report progress too. Check the start and end of the deliberate block.
  const last = logLines.findIndex((line) => / blocked \d+ ms in blockOnPurpose /.test(line))
  const started = logLines
    .slice(0, last)
    .findLast((line) => / ms so far, still blocked /.test(line))
  const lines = [started ?? '', logLines[last] ?? '']
  expect(lines[0], logLines.join('\n')).toMatch(
    / stall: main process blocked for \d+ ms so far, still blocked \| /
  )
  expect(lines[1], logLines.join('\n')).toMatch(
    / stall: main process blocked \d+ ms in blockOnPurpose /
  )
  expect(Number(lines[1].match(/ blocked (\d+) ms/)?.[1])).toBeGreaterThanOrEqual(1400)
  // What tells memory fetched back from the disk from a full computer.
  for (const line of lines) {
    expect(line).toMatch(
      / \| own memory in RAM \d+ MB \(before \d+ MB, least \d+ MB\) \| all processors \d+ % busy \| memory pages brought in \d+, from the drive (?:\d+|not known) \| drive [^|]+ \| watcher late by \d+\.\d s \| window minimised \| /
    )
    const [, now, before, least] = line
      .match(/RAM (\d+) MB \(before (\d+) MB, least (\d+)/)!
      .map(Number)
    expect(before).toBeGreaterThan(20)
    expect(least).toBeLessThanOrEqual(Math.min(now, before))
  }
}, 10000)

it('says how many memory pages a standstill brought in and how long the drive took to answer', async () => {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  const stop = watchStalls(log)
  await wait(1500)
  blockOnPurpose(1500)
  await wait(1500)
  const end = Date.now() + 1500
  // Memory nobody had yet: each part is brought in when it is first written to.
  const kept: Buffer[] = []
  while (Date.now() < end) {
    if (kept.length < 24) kept.push(Buffer.alloc(4 << 20, 1))
  }
  const lines = await standstills(log, 2)
  stop()
  expect(lines).toHaveLength(2)
  const pages = lines.map((line) => {
    // The drive is asked once, when the standstill is first seen; a busy one answers after its end.
    expect(line).toMatch(/ \| drive (?:answered in|has not answered for) \d+\.\d s \| /)
    return Number(
      line.match(/ \| memory pages brought in (\d+), from the drive (\d+|not known) \| /)![1]
    )
  })
  expect(pages[1]).toBeGreaterThan(pages[0] + 20)
}, 12000)

it('says all the jobs a standstill was made of, each with its own time, and what was none of them', async () => {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  // By the clock the jobs are measured with: the other one counts whole milliseconds only, and a
  // block by it can be up to one shorter.
  const actual: Record<string, number> = {}
  const block = (ms: number, name?: string) => {
    const start = performance.now()
    while (performance.now() - start < ms) {}
    if (name) actual[name] = performance.now() - start
  }
  const stop = watchStalls(log, { jobs })
  await wait(300)
  // Before it, and in a short one: neither belongs to the next.
  setTimeout(() => job('early', () => block(150)), 0)
  setTimeout(() => job('short', () => block(700)), 300)
  await wait(1600)
  // One after the other, without a pause for anything else; one job inside another counts once.
  setTimeout(() => {
    job('saving', () => block(850, 'saving'))
    job('tick', () => {
      block(200, 'tick')
      job('index', () => block(300, 'index'))
    })
    expect(() =>
      job('tick', () => {
        throw new Error('as it is')
      })
    ).toThrow('as it is')
    block(250, 'other')
  }, 0)
  // The line comes from another thread, on a busy computer late: it is waited for, not a set time.
  const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n') : [])
  const over = () => lines().filter((l) => / blocked \d+ ms in /.test(l))
  await wait(1500)
  for (let i = 0; i < 80 && !over().length; i++) {
    await wait(100)
  }
  await wait(300)
  stop()
  const ends = over()
  expect(ends).toHaveLength(1)
  const [, made] = ends[0].match(/ \| made of: ([^|]*) \| /)!
  const ms = Object.fromEntries(
    made.split(', ').map((p) => [p.replace(/ \d+ ms$/, ''), +p.match(/(\d+) ms$/)![1]])
  )
  expect(Object.keys(ms).toSorted()).toEqual(['index', 'other', 'saving', 'tick'])
  // Allow watcher sampling and rounding, while still detecting a nested job counted twice.
  for (const name of ['saving', 'index', 'tick']) {
    expect(ms[name], name).toBeGreaterThanOrEqual(Math.floor(actual[name]))
  }
  expect(ms.tick - actual.tick).toBeLessThan(actual.index / 2)
  expect(ms.other).toBeGreaterThanOrEqual(100)
}, 15000)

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
    expect(text).toMatch(
      / stall: main process blocked for \d+ ms so far, still blocked \| [^\n]+\n/
    )
    expect(text).toMatch(/ stall: main process still blocked after 5 s( in [^\n]+)?\n/)
  } finally {
    child.kill('SIGKILL')
  }
}, 40000)

it('has a stop in the log that its watcher slept through, once', async () => {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  const program = `require(${JSON.stringify(join(__dirname, 'stall-watch.ts'))}).watchStalls(${JSON.stringify(log)})
    setInterval(() => {}, 1000); setTimeout(() => console.log('up'), 700)`
  const child = spawn(process.execPath, ['--experimental-strip-types', '-e', program], {
    stdio: ['ignore', 'pipe', 'ignore']
  })
  try {
    await new Promise((up) => child.stdout.once('data', up))
    // The whole program stands still, as when its memory comes back from the disk.
    child.kill('SIGSTOP')
    await wait(1700)
    child.kill('SIGCONT')
    const read = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
    for (let t = 0; t < 60 && !read(); t++) {
      await wait(100)
    }
    await wait(500)
    const lines = read().trim().split('\n')
    expect(lines).toHaveLength(1)
    const [, ms, late] = lines[0].match(
      / stall: main process blocked (\d+) ms in a time its watcher stood still too \| .* \| watcher late by ([\d.]+) s/
    )!
    expect(+ms).toBeGreaterThan(1300)
    expect(+late).toBeGreaterThan(1)
  } finally {
    child.kill('SIGKILL')
  }
}, 20000)

/** A main thread that never comes back, ended from outside after `line` is in the log. */
async function frozen(block: string, line: RegExp) {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const log = join(dir, 'signals.log')
  const watch = join(__dirname, 'stall-watch.ts')
  const program = `const w = require(${JSON.stringify(watch)}); w.watchStalls(${JSON.stringify(log)})
    w.noteMemory?.(2 * 1073741824, Date.now())
    ${block}
    setTimeout(freeze, 300)
    setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['--experimental-strip-types', '-e', program], {
    stdio: ['ignore', 'ignore', 'pipe']
  })
  let said = ''
  child.stderr.on('data', (d) => (said += d))
  child.on('exit', (code, signal) => (said += `ended: ${code ?? signal}`))
  try {
    const read = () => (existsSync(log) ? readFileSync(log, 'utf8') : '')
    for (let t = 0; t < 48 && !line.test(read()); t++) {
      await wait(250)
    }
    // Without its line: what the program itself said.
    return line.test(read()) ? read() : `${read()}\nNO LINE. ${said}`
  } finally {
    child.kill('SIGKILL')
  }
}

it('has the functions of a busy main thread in the log 2 s into the freeze', async () => {
  const line =
    /still blocked after 2 s in spin .*\| waited for: not known \| longest call out: none over 0\.05 s \| processor \d{3,} ms .*\| free memory [\d.]+ GB, Ubuntu 2\.0 GB \d+ s ago\n/
  const text = await frozen(
    'function spin() { const end = Date.now() + 60000; while (Date.now() < end) {} }\n function freeze() { spin() }',
    line
  )
  expect(text).toMatch(line)
}, 20000)

it('names who called out when the main thread sits in work outside JavaScript', async () => {
  const line =
    /after 2 s in work outside JavaScript \| waited for: program sleep \| longest call out: program sleep \d\.\d s, still running \| processor \d{1,3} ms .*\| last call out: execSync sleep by .*waitOutside.*\(inside it now\) \| free memory/
  const text = await frozen(
    "function waitOutside() { require('node:child_process').execSync('sleep 30', { timeout: 20000 }) }\n function freeze() { waitOutside() }",
    line
  )
  expect(text).toMatch(line)
  // Nothing of the command but the program's name.
  expect(text).not.toContain('sleep 30')
}, 20000)

// What a line says the app waited for, once the standstill is over.
async function ended(block: string) {
  const line = /stall: main process blocked \d+ ms in [^\n]*\n/
  const text = await frozen(block, line)
  return text.match(line)?.[0] ?? text
}

it('says a blocked file read, without the name of the file', async () => {
  const pipe = join(mkdtempSync(join(tmpdir(), 'fifo-')), 'secret-name.json')
  execFileSync('mkfifo', [pipe])
  // Opening it waits for the reader: the 2.2 s begin with the read, however late the program starts.
  const writer = spawn('sh', ['-c', `exec 3> ${pipe}; sleep 2.2; echo x >&3`], { stdio: 'ignore' })
  const line = await ended(
    `function freeze() { require('node:fs').readFileSync(${JSON.stringify(pipe)}) }`
  )
  writer.kill()
  rmSync(dirname(pipe), { recursive: true, force: true })
  expect(line).toMatch(
    /\| waited for: file read \.json \| longest call out: file read \.json [\d.]+ s \|/
  )
  expect(line).not.toContain('secret-name')
}, 20000)

it('says "not known" for a wait nobody noted', async () => {
  const line = await ended(
    'function freeze() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1800) }'
  )
  expect(line).toMatch(/\| waited for: not known \| longest call out: none over 0\.05 s \|/)
  expect(line).not.toContain('page fault')
}, 20000)

it('gives the processor time of the main thread as a number, and no word for it', async () => {
  const line = await ended(
    'function freeze() { const end = Date.now() + 1800; while (Date.now() < end) {} }'
  )
  // A busy computer gives it less than the 1.8 s: 0.7 s was seen.
  expect(line).toMatch(/\| waited for: not known \|.*\| main thread processor \d{3,} ms \|/)
}, 20000)

it('does not name a call whose note failed, nor an earlier one in its place', async () => {
  const line = await ended(`
    const { statSync } = require('node:fs')
    function freeze() {
      statSync('/')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1800)
      Error.captureStackTrace = () => { throw new Error('noting broke') }
      statSync('/')
    }`)
  expect(line).toMatch(/\| waited for: not known \| longest call out: none over 0\.05 s \|/)
}, 20000)

it('does not take the computing of another thread for that of the main thread', async () => {
  const line = await ended(`
    const { Worker } = require('node:worker_threads')
    new Worker('for (;;) {}', { eval: true }).unref()
    function freeze() { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1800) }`)
  expect(line).toMatch(/\| waited for: not known \|/)
}, 20000)

it('a note that fails never replaces the result or the error of a call', () => {
  dir = mkdtempSync(join(tmpdir(), 'stall-'))
  const stop = watchStalls(join(dir, 'signals.log'))
  const run = require('node:child_process').execFileSync
  const real = Buffer.prototype.write
  let said = ''
  let status: unknown
  Buffer.prototype.write = () => {
    throw new Error('noting broke')
  }
  try {
    said = String(run('sh', ['-c', 'sleep 0.1; echo ok']))
    run('sh', ['-c', 'sleep 0.1; exit 3'], { stdio: 'ignore' })
  } catch (error) {
    status = (error as { status?: number }).status ?? String(error)
  } finally {
    Buffer.prototype.write = real
    stop()
  }
  expect([said, status]).toEqual(['ok\n', 3])
})

it('reads the name and the time of a call together, or not at all', () => {
  const steady = new Function(`${STEADY}; return steady`)() as <T>(
    version: Int32Array,
    read: () => T
  ) => T | undefined
  const version = new Int32Array(new SharedArrayBuffer(12))
  let reads = 0
  // Another call is written while the first one is read: read again.
  expect(
    steady(version, () => {
      if (++reads === 1) {
        Atomics.add(version, 2, 2)
      }
      return reads
    })
  ).toBe(2)
  Atomics.store(version, 2, 1)
  expect(steady(version, () => 'half written')).toBeUndefined()
})

it('names only programs the app itself runs, never one of the person', () => {
  expect(safe('spawn', 'C:\\Users\\x\\Acme-Payroll.exe')).toBe('other')
  expect(safe('execSync', 'TOKEN=1 /home/x/acme-tool --run')).toBe('other')
  expect(safe('spawn', 'C:\\Windows\\System32\\WSL.exe')).toBe('wsl')
  expect(safe('execFileSync', '/usr/bin/git')).toBe('git')
})

it('keeps folders out of the log, also with spaces, brackets and Windows paths', () => {
  expect(bare('    at save (C:\\Users\\Ann Lee\\Program Files (x86)\\app\\main.js:3:9)')).toBe(
    'save (main.js:3:9)'
  )
  expect(bare('    at C:\\Users\\Ann Lee (x)\\app\\main.js:3:9')).toBe('main.js:3:9')
  expect(bare('    at Object.read (/home/ann lee/app/main.js:1:2)')).toBe(
    'Object.read (main.js:1:2)'
  )
})

it('reports the fixed operation while the main thread is still blocked', async () => {
  const line = /still blocked after 2 s .*\| active operation: state parse \|/
  const text = await frozen(
    "function freeze() { w.operation('state parse', () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000)) }",
    /still blocked after 2 s .*\| active operation: state parse \|[^\n]*\n/
  )
  expect(text).toMatch(line)
}, 20000)
