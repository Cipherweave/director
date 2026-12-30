import { build } from 'esbuild'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { runProcess, setProcessStarter, spawnProcess } from '@director/process-host'
import { chatProcess, hasAgentProcessRegistrations } from '../main/memory/agent-process-registry'
import { patience, startAside } from './start-aside'

const SLOW = 1200
const dir = mkdtempSync(join(tmpdir(), 'aside-'))
const file = join(dir, 'worker.cjs')
const slow = vi.fn()
let aside: ReturnType<typeof startAside>
beforeAll(async () => {
  await build({
    entryPoints: ['src/director/start-aside-slow.ts'],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    conditions: ['director-source']
  })
})
beforeEach(() => {
  slow.mockClear()
})
function use(ms: number) {
  process.env.SLOW_START = String(ms)
  aside = startAside(file, slow)
  setProcessStarter(aside.start)
}
afterEach(async () => {
  setProcessStarter()
  await aside?.end()
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The longest time in which nothing else of the app got its turn. */
function stops() {
  let last = performance.now()
  let longest = 0
  const t = setInterval(() => {
    longest = Math.max(longest, performance.now() - last)
    last = performance.now()
  }, 5)
  return () => {
    clearInterval(t)
    return Math.max(longest, performance.now() - last)
  }
}
const node = (code: string) => ({ program: process.execPath, args: ['-e', code] })
const all = async (s: NodeJS.ReadableStream) => {
  let text = ''
  for await (const part of s) {
    text += String(part)
  }
  return text
}
const over = (c: ReturnType<typeof spawnProcess>) =>
  new Promise<[number | null, string | null]>((done) => c.once('close', (a, b) => done([a, b])))

it('a slow start holds up neither the app nor a program that runs, and nothing typed is lost', async () => {
  use(SLOW)
  const first = spawnProcess({ program: 'cat' })
  await new Promise((done) => first.once('spawn', done))
  const done = stops()
  const from = performance.now()
  const second = spawnProcess({ program: 'cat' })
  expect(second.pid).toBeUndefined()
  second.stdin.write('typed before it ran\n')
  first.stdin.write('still here\n')
  const answer = String(await new Promise((r) => first.stdout.once('data', r)))
  expect([answer, second.pid]).toEqual(['still here\n', undefined])
  expect(performance.now() - from).toBeLessThan(SLOW / 2)
  await new Promise((r) => second.once('spawn', r))
  expect(performance.now() - from).toBeGreaterThan(SLOW * 0.9)
  second.stdin.end('and after\n')
  expect(await all(second.stdout)).toBe('typed before it ran\nand after\n')
  expect(await over(second)).toEqual([0, null])
  expect(done()).toBeLessThan(SLOW / 3)
  expect(slow.mock.calls[1][1]).toBeGreaterThan(SLOW * 0.9)
  first.stdin.end()
  await over(first)
})
it('somebody else on this computer who comes to its pipes first hears nothing and takes nothing', async () => {
  use(300)
  const child = spawnProcess({ program: 'cat' })
  child.stdin.write('secret\n')
  const { pipes } = child as unknown as { pipes: string[] }
  const heard: string[] = []
  const guests = [...pipes, ...pipes].map((name, i) => {
    const guest = connect(name).on('data', (d) => heard.push(String(d)))
    guest.on('error', () => undefined)
    if (i % 2) {
      guest.write('x'.repeat(100))
    }
    return new Promise((gone) => guest.once('close', gone))
  })
  expect(String(await new Promise((r) => child.stdout.once('data', r)))).toBe('secret\n')
  child.stdin.end()
  child.stdout.resume()
  expect(await over(child)).toEqual([0, null])
  await Promise.all(guests)
  expect(heard).toEqual([])
})
it('says how it ended, with all its output', async () => {
  use(0)
  const big = `process.stderr.write('oh');process.stdout.write('x'.repeat(5e6)+'end',()=>process.exit(3))`
  const r = await runProcess({ ...node(big), timeoutMs: 10000 })
  expect([r.code, r.signal, r.stderr, r.stdout.length, r.stdout.endsWith('xend')]).toEqual([
    3,
    null,
    'oh',
    5e6 + 3,
    true
  ])
  const input = await runProcess({ program: 'cat', input: 'words' })
  expect(input.stdout).toBe('words')
})
it('a program that is not there is an error, not an end', async () => {
  use(0)
  await expect(runProcess({ program: '/nowhere/at/all' })).rejects.toMatchObject({ code: 'ENOENT' })
  const child = spawnProcess({ program: '/nowhere/at/all' })
  const closed = over(child)
  const error = await new Promise<NodeJS.ErrnoException>((r) => child.once('error', r))
  expect([error.code, child.pid]).toEqual(['ENOENT', undefined])
  await closed
})
it('one stopped before it ran is stopped as soon as it runs', async () => {
  use(400)
  const child = spawnProcess({ program: 'sleep', args: ['30'] })
  expect(child.kill()).toBe(true)
  expect(await over(child)).toEqual([null, 'SIGTERM'])
  expect(child.kill()).toBe(false)
})
it('the time of a program begins when it runs', async () => {
  use(700)
  const ok = await runProcess({ program: 'echo', args: ['hi'], timeoutMs: 500 })
  expect([ok.stdout, ok.timedOut]).toEqual(['hi\n', false])
  const late = await runProcess({ program: 'sleep', args: ['30'], timeoutMs: 300 })
  expect(late.timedOut).toBe(true)
})
it('its number is noted for the map when it comes, not after its chat is gone', async () => {
  use(200)
  const child = spawnProcess({ program: 'cat' })
  const { unlink } = chatProcess(child, 'chat')
  expect(hasAgentProcessRegistrations()).toBe(false)
  await new Promise((r) => child.once('spawn', r))
  expect(hasAgentProcessRegistrations()).toBe(true)
  unlink()
  expect(hasAgentProcessRegistrations()).toBe(false)
  child.stdin.end()
  await over(child)
  const gone = spawnProcess({ program: 'cat' })
  chatProcess(gone, 'gone').unlink()
  await new Promise((r) => gone.once('spawn', r))
  expect(hasAgentProcessRegistrations()).toBe(false)
  gone.stdin.end()
  await over(gone)
})
it('without its thread a running program goes on, and new ones start as before', async () => {
  use(0)
  const child = spawnProcess({ program: 'cat' })
  await new Promise((r) => child.once('spawn', r))
  await aside.end()
  child.stdin.write('on')
  expect(String(await new Promise((r) => child.stdout.once('data', r)))).toBe('on')
  child.stdin.end()
  child.stdout.resume()
  await over(child)
  expect((await runProcess({ program: 'echo', args: ['new'] })).stdout).toBe('new\n')
  const none = startAside(join(dir, 'missing.cjs'), slow)
  setProcessStarter(none.start)
  await vi.waitFor(() => expect(none.count().threads).toBe(0), 10000)
  expect((await runProcess({ program: 'echo', args: ['direct'] })).stdout).toBe('direct\n')
})
const marks = join(dir, 'ran')
it('one that waits for its turn and is stopped never runs, and says so at once', async () => {
  use(700)
  const first = spawnProcess({ program: 'cat' })
  const second = spawnProcess({ program: 'sh', args: ['-c', `echo ran >> ${marks}`] })
  second.stdin.write('typed')
  const closed = over(second)
  expect(second.kill()).toBe(true)
  expect(await closed).toEqual([null, 'SIGTERM'])
  expect(first.pid).toBeUndefined()
  const third = runProcess({
    program: 'sh',
    args: ['-c', `echo ran >> ${marks}`],
    timeoutMs: 50,
    signal: AbortSignal.timeout(100)
  })
  await third.catch(() => undefined)
  await new Promise((r) => first.once('spawn', r))
  first.stdin.end()
  await over(first)
  await runProcess({ program: 'true' })
  expect(existsSync(marks)).toBe(false)
})
it('what was typed into one stopped while it starts does not run', async () => {
  use(500)
  const shell = spawnProcess({ program: 'sh' })
  shell.stdin.write(`echo ran >> ${marks}\n`)
  const closed = over(shell)
  await new Promise((r) => setTimeout(r, 250))
  shell.kill()
  await closed
  expect(existsSync(marks)).toBe(false)
})
it('a start that fails leaves nothing open', async () => {
  use(0)
  await runProcess({ program: 'true' })
  await new Promise((r) => setTimeout(r, 100))
  const pipes = () => process.getActiveResourcesInfo().filter((r) => /Pipe/.test(r)).length
  const before = pipes()
  for (let i = 0; i < 10; i++) {
    await runProcess({ program: '/nowhere/at/all' }).catch(() => undefined)
  }
  await vi.waitFor(() => expect(pipes()).toBe(before), 10000)
})
it('a start that never returns holds up only itself', async () => {
  use(0)
  await aside.end()
  process.env.SLOW_START = '6000'
  // The first look comes long before the thread itself is ready.
  aside = startAside(file, slow, 20, 60000)
  setProcessStarter(aside.start)
  const stuck = spawnProcess({ program: 'cat' })
  const waits = spawnProcess({ program: 'echo', args: ['next'] })
  process.env.SLOW_START = '0'
  expect(await all(waits.stdout)).toBe('next\n')
  expect(stuck.pid).toBeUndefined()
  await new Promise((r) => stuck.once('spawn', r))
  stuck.stdin.end('late')
  expect(await all(stuck.stdout)).toBe('late')
  expect(await over(stuck)).toEqual([0, null])
})
it('a start that does not come at all has failed; should it come later, it is ended at once', async () => {
  use(0)
  await aside.end()
  process.env.SLOW_START = '2500'
  aside = startAside(file, slow, 60, 600)
  setProcessStarter(aside.start)
  const mark = join(dir, 'late')
  const lost = spawnProcess({
    program: process.execPath,
    args: ['-e', `setTimeout(()=>require('fs').writeFileSync(${JSON.stringify(mark)},''),700)`]
  })
  const error = new Promise<NodeJS.ErrnoException>((done) => lost.once('error', done))
  const closed = over(lost)
  process.env.SLOW_START = '0'
  expect(await error).toMatchObject({ code: 'ETIMEDOUT' })
  await closed
  expect([lost.pid, slow.mock.calls.length]).toEqual([undefined, 0])
  // Its thread is still held by it, and is heard when it comes back.
  expect(aside.count().programs).toBe(1)
  await vi.waitFor(() => expect(aside.count()).toEqual({ threads: 1, programs: 0 }), 10000)
  await new Promise((r) => setTimeout(r, 1200))
  expect(existsSync(mark)).toBe(false)
  expect((await runProcess({ program: 'echo', args: ['on'] })).stdout).toBe('on\n')
}, 20000)
it('with no thread free, those behind a hung start go on as soon as one is', async () => {
  use(0)
  await aside.end()
  const cat = () => spawnProcess({ program: 'cat' }).on('error', () => undefined)
  const threads = (n: number) => vi.waitFor(() => expect(aside.count().threads).toBe(n), 5000)
  // Each thread takes the time that stands here when it is opened.
  process.env.SLOW_START = '4000'
  aside = startAside(file, slow, 60, 300)
  setProcessStarter(aside.start)
  for (const next of [2, 3, 4]) {
    if (next === 4) {
      process.env.SLOW_START = '7000'
    }
    cat()
    await threads(next)
  }
  process.env.SLOW_START = '0'
  const from = performance.now()
  const fourth = cat()
  const failed = new Promise((r) => fourth.once('error', r))
  const behind = runProcess({ program: 'echo', args: ['on'] })
  await failed
  expect(aside.count().threads).toBe(4)
  expect((await behind).stdout).toBe('on\n')
  // The fourth comes back after seven seconds, and the next one there would take as long again.
  expect(performance.now() - from).toBeLessThan(6500)
}, 20000)
it('a healthy start that waited behind others for long is not taken for a hung one', async () => {
  use(0)
  await aside.end()
  process.env.SLOW_START = '400'
  aside = startAside(file, slow, 1500)
  setProcessStarter(aside.start)
  let most = 0
  const look = setInterval(() => (most = Math.max(most, aside.count().threads)), 10)
  const all = await Promise.all(
    Array.from({ length: 10 }, () => runProcess({ program: 'sh', args: ['-c', 'exit 3'] }))
  )
  clearInterval(look)
  expect(all.map((r) => r.code)).toEqual(Array(10).fill(3))
  expect(most).toBe(1)
})
it('a program that closed its output still counts as running when the thread is gone', async () => {
  use(0)
  const child = spawnProcess({
    program: process.execPath,
    args: ['-e', "require('fs').closeSync(1);setInterval(()=>{},1e3)"]
  })
  child.stdout.resume()
  child.stderr.resume()
  await new Promise((r) => child.stdout.once('end', r))
  await aside.end()
  await new Promise((r) => setTimeout(r, 300))
  expect(child.exitCode ?? child.signalCode).toBeNull()
  expect(child.kill('SIGKILL')).toBe(true)
  await over(child)
})
it('patience with a program begins when it runs', async () => {
  use(600)
  const child = spawnProcess({ program: 'cat' })
  const from = performance.now()
  await new Promise<void>((r) => void patience(child, 200, r))
  expect(performance.now() - from).toBeGreaterThan(750)
  child.stdin.end()
  await over(child)
})
it('ones called off are forgotten, and a thread that hung ends when nothing is left on it', async () => {
  use(0)
  await aside.end()
  process.env.SLOW_START = '900'
  aside = startAside(file, slow, 200, 60000)
  setProcessStarter(aside.start)
  const hangs = spawnProcess({ program: 'cat' })
  const off = Array.from({ length: 5 }, () => spawnProcess({ program: 'cat' }))
  process.env.SLOW_START = '0'
  off.forEach((c) => c.kill())
  await Promise.all(off.map(over))
  expect(aside.count()).toEqual({ threads: 1, programs: 1 })
  const ended = over(hangs)
  hangs.kill()
  await runProcess({ program: 'true' })
  await ended
  const next = spawnProcess({ program: 'cat' })
  await new Promise((r) => next.once('spawn', r))
  next.stdin.end()
  await over(next)
  // A busy computer may have needed one thread more; each goes when nothing is left on it.
  await vi.waitFor(() => expect(aside.count()).toEqual({ threads: 1, programs: 0 }), 10000)
})
it('what is written after a running program closed its input is an error, as before', async () => {
  use(0)
  const child = spawnProcess({
    program: process.execPath,
    args: ['-e', "require('fs').closeSync(0);console.log('shut');setInterval(()=>{},1e3)"]
  })
  const error = new Promise<NodeJS.ErrnoException>((r) => child.stdin.once('error', r))
  await new Promise((r) => child.stdout.once('data', r))
  await new Promise((r) => setTimeout(r, 100))
  child.stdin.write('anybody?')
  expect((await error).code).toBe('EPIPE')
  child.kill()
  await over(child)
})
