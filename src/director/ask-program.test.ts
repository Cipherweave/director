import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { beforeEach, expect, it, vi } from 'vitest'

const own = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('./runtime', async (real) => ({
  ...(await real<object>()),
  guest: (folder: string) => folder.startsWith('/'),
  launchProgram: own.start
}))
import { askProgram, GUEST_PATHS_FAILED } from './ubuntu-calls'

const answer = (code: number, stdout: string) => ({
  code,
  stdout,
  stderr: '',
  timedOut: false,
  outputTruncated: false
})
const shell = (run: () => Promise<ReturnType<typeof answer> | null>) => ({
  run: vi.fn(run),
  dispose: () => undefined
})
beforeEach(() => {
  own.start.mockReset().mockImplementation(() => {
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()]
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr })
    setImmediate(() => {
      stdout.emit('data', 'own start')
      child.emit('close', 0)
    })
    return child
  })
})

it('a slow question in Ubuntu starts no program and leaves the main thread free', async () => {
  const open = shell(() => new Promise((r) => setTimeout(() => r(answer(1, 'late')), 300)))
  let ticks = 0
  const timer = setInterval(() => ticks++, 10)
  const r = await askProgram('/home/me', 'claude', ['-p', '/usage'], 1000, 'list', open)
  clearInterval(timer)
  // Also an answer with an error is the answer: it is not asked a second time.
  expect(r.stdout).toBe('late')
  expect(ticks).toBeGreaterThan(10)
  expect(own.start).not.toHaveBeenCalled()
  expect(open.run.mock.calls[0]).toEqual([
    expect.stringContaining("'list' 'guest' 'claude' '-p' '/usage'"),
    { timeoutMs: 1000 }
  ])
})

it('without the open shell, or for a Windows folder, the program is started as before', async () => {
  for (const [folder, open] of [
    ['/home/me', shell(async () => null)],
    ['/home/me', shell(async () => answer(GUEST_PATHS_FAILED, ''))],
    ['C:\\Users\\me', shell(async () => answer(0, 'shell'))]
  ] as const) {
    expect((await askProgram(folder, 'claude', ['--version'], 1000, 'list', open)).stdout).toBe(
      'own start'
    )
  }
  expect(own.start).toHaveBeenCalledTimes(3)
})

it('a whole answer is taken at once, however long the program takes to close', async () => {
  own.start.mockImplementation(() => {
    const [stdin, stdout, stderr] = [new PassThrough(), new PassThrough(), new PassThrough()]
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, kill: () => true })
    setImmediate(() => stdout.emit('data', '{"result":'))
    setTimeout(() => stdout.emit('data', '"all"}'), 20)
    return child
  })
  const began = Date.now()
  const whole = (out: string) => out.endsWith('}')
  const r = await askProgram('C:\\Users\\me', 'claude', [], 5000, 'list', undefined, whole)
  expect(r.stdout).toBe('{"result":"all"}')
  expect(Date.now() - began).toBeLessThan(2000)
})
