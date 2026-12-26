import { beforeEach, expect, it, vi } from 'vitest'

const audit = vi.hoisted(() => vi.fn<(line: string) => void>())
vi.mock('./signals', () => ({ audit }))
import { runProcess } from '@director/process-host'
import { setSpawnObserver } from '@director/process-host/spawn-observer'
import { slowStarts, watchStarts } from './slow-start'

let lines: string[] = []
let clock = 0
let seen: ReturnType<typeof slowStarts>
beforeEach(() => {
  lines = []
  clock = 0
  seen = slowStarts(
    (line) => lines.push(line),
    () => clock
  )
})
it('only a start of over a second, and only the name of the program', () => {
  seen('git', 8)
  seen('git', 1000)
  seen('C:\\Users\\Some One\\secret folder\\wsl.exe', 27357.4)
  clock = 20_000
  seen('/home/someone/.nvm/bin/claude', 1001)
  clock = 40_000
  seen('/bin/a b\nc', 2000)
  expect(lines).toEqual([
    'slow start: wsl.exe took 27357 ms',
    'slow start: claude took 1001 ms',
    'slow start: a?b?c took 2000 ms'
  ])
})
it('at most one line in ten seconds, and the next one counts what was left out', () => {
  for (; clock <= 60_000; clock += 500) {
    seen('git', 1500)
  }
  expect(lines).toHaveLength(7)
  expect(lines[1]).toBe('slow start: git took 1500 ms, 19 more slow ones since the last line')
})
it('a real start that takes long is written down without its arguments', async () => {
  watchStarts()
  try {
    // The clock the process library measures with jumps while the program is being made.
    let at = 0
    const time = vi.spyOn(performance, 'now').mockImplementation(() => (at += 1500))
    const done = runProcess({ program: '/bin/echo', args: ['token-123'], timeoutMs: 5000 })
    time.mockRestore()
    expect((await done).stdout).toContain('token-123')
    expect(audit).toHaveBeenCalledOnce()
    expect(audit.mock.calls[0][0]).toMatch(/^slow start: echo took \d+ ms$/)
  } finally {
    setSpawnObserver(null)
  }
})
