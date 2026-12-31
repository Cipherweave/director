import { afterEach, expect, it, vi } from 'vitest'
import { criticalLog, type Fault } from './critical-log'

const faults: Fault[] = [
  'main crash',
  'main exception',
  'main rejection',
  'window error',
  'window rejection',
  'window load',
  'window exited',
  'window send',
  'helper failed',
  'helper reported failure',
  'child exited',
  'chat start',
  'chat resume',
  'chat ended',
  'message failed',
  'task unconfirmed',
  'state read',
  'state damaged',
  'state save',
  'remote state damaged',
  'remote state read',
  'update failed',
  'update recovery failed',
  'reload failed',
  'remote unavailable',
  'command timeout',
  'command failed'
]

afterEach(() => vi.useRealTimers())

it.each(faults)('writes %s only on a fault and counts repeat reports per minute', (kind) => {
  vi.useFakeTimers()
  const write = vi.fn()
  const report = criticalLog(write)
  vi.advanceTimersByTime(60_000)
  expect(write).not.toHaveBeenCalled()

  let error: Error | undefined
  try {
    throw Object.assign(new TypeError('chat words from Name /home/person/private.txt secret key'), {
      code: 'ECONNRESET'
    })
  } catch (thrown) {
    error = thrown as Error
  }
  report(kind, 'main', error)
  report(kind, 'main', error)
  report(kind, 'main', error)
  vi.advanceTimersByTime(59_999)
  expect(write).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1)
  expect(write).toHaveBeenCalledTimes(2)
  expect(write.mock.calls[0][0]).toContain(`critical: ${kind} |`)
  expect(write.mock.calls[0][0]).toMatch(/\| count 1 \| TypeError ECONNRESET\n$/)
  expect(write.mock.calls[1][0]).toMatch(/\| count 2 \| TypeError ECONNRESET\n$/)
  expect(write.mock.calls.flat().join(' ')).not.toMatch(
    /chat words|Name|private.txt|person|secret key/
  )
})

it('does not record forged type names or codes', () => {
  const write = vi.fn()
  criticalLog(write)(
    'helper failed',
    'commands',
    { name: 'privateName', code: 'privateAddress' },
    true
  )
  expect(write).toHaveBeenCalledWith(
    expect.stringMatching(/critical: helper failed \| commands \| count 1 \| unknown\n$/),
    true
  )
})

it('counts the same fault separately at each call site', () => {
  vi.useFakeTimers()
  const write = vi.fn()
  const report = criticalLog(write)
  report('helper failed', 'commands')
  report('helper failed', 'commands')
  report('helper failed', 'ubuntu-link')
  vi.advanceTimersByTime(60_000)
  expect(write.mock.calls.map(([line]) => line.split(' | ').slice(1).join(' | ').trim())).toEqual([
    'commands | count 1',
    'ubuntu-link | count 1',
    'commands | count 1'
  ])
})

it('counts submission failures by agent and fixed reason without copying private fields', () => {
  vi.useFakeTimers()
  const write = vi.fn()
  const report = criticalLog(write)
  const submit = { agent: 'codex', reason: 'no turn', chat: 'private chat' } as const
  for (let i = 0; i < 3; i++) {
    report('message failed', 'program-screen', undefined, false, submit)
  }
  report('message failed', 'program-screen', undefined, false, { ...submit, agent: 'claude' })
  report('message failed', 'program-screen', undefined, false, { ...submit, reason: 'size' })
  vi.advanceTimersByTime(60_000)
  expect(write.mock.calls.map(([line]) => line.split(' | ').slice(2).join(' | ').trim())).toEqual([
    'count 1 | codex | no turn',
    'count 1 | claude | no turn',
    'count 1 | codex | size',
    'count 2 | codex | no turn'
  ])
})

it('names the failed step of a Reload and the error code, and nothing the window says', () => {
  const write = vi.fn()
  criticalLog(write)(
    'reload failed',
    'handover',
    Object.assign(new Error('private words'), { code: 'ENOSPC' }),
    false,
    undefined,
    'saving'
  )
  expect(write.mock.calls[0][0]).toMatch(
    /critical: reload failed \| handover \| count 1 \| saving \| Error ENOSPC\n$/
  )
  expect(write.mock.calls[0][0]).not.toContain('private')
})
