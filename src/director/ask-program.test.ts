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
  let giveAnswer!: (value: ReturnType<typeof answer>) => void
  const waiting = new Promise<ReturnType<typeof answer>>((resolve) => {
    giveAnswer = resolve
  })
  const open = shell(() => waiting)
  const received = vi.fn()
  const asking = askProgram('/home/me', 'claude', ['-p', '/usage'], 1000, 'list', open).then(
    received
  )
  await new Promise<void>((done) => setImmediate(done))
  expect(received).not.toHaveBeenCalled()
  expect(own.start).not.toHaveBeenCalled()
  giveAnswer(answer(1, 'late'))
  await asking
  // Also an answer with an error is the answer: it is not asked a second time.
  expect(received.mock.calls[0]?.[0].stdout).toBe('late')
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
  vi.useFakeTimers()
  try {
    const stdout = new PassThrough()
    const kill = vi.fn()
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      kill
    })
    own.start.mockReturnValue(child)
    const received = vi.fn()
    const result = askProgram('C:\\Users\\me', 'claude', [], 5000, 'list', undefined, (out) =>
      out.endsWith('}')
    ).then(received)
    stdout.emit('data', '{"result":')
    await vi.advanceTimersByTimeAsync(0)
    expect(received).not.toHaveBeenCalled()
    stdout.emit('data', '"all"}')
    await vi.advanceTimersByTimeAsync(0)
    expect(received.mock.calls[0]?.[0].stdout).toBe('{"result":"all"}')
    expect(kill).toHaveBeenCalled()
    await result
  } finally {
    vi.useRealTimers()
  }
})
