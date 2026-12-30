import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./signals', () => ({ critical: vi.fn(), recorder: () => () => undefined }))
import { COVER, opens, paused, resume, uncovers, wake } from './resume'
import type { Chat } from './shared'

const node = (name: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id: name,
    parent,
    name,
    agent: 'claude',
    model: '',
    state: 'Paused',
    line: '',
    start: 0,
    depth: parent ? 1 : 0,
    messages: [],
    interactive: true,
    ...extra
  }) as Chat
function host() {
  const launched: string[] = []
  return {
    launched,
    preflight: async () => undefined,
    launch: (n: Chat) => {
      launched.push(n.name)
      n.state = 'Starting'
    }
  }
}
const team = () => [
  node('Director', null),
  node('Site', 'Director', { kept: true, cut: true }),
  node('Data', 'Director', { kept: true, held: true }),
  node('Worker', 'Site'),
  node('Other tab', null),
  node('Awake', 'Director', { state: 'Idle' }),
  node('Gone', 'Director', { archived: true })
]

describe('one Continue', () => {
  it('opens a session again without a word, also one cut off mid turn', () => {
    const h = host()
    const idle = node('Idle one', null)
    const cut = node('Cut one', null, { cut: true })
    expect([resume(idle, h), resume(cut, h)]).toEqual([true, true])
    expect(h.launched).toEqual(['Idle one', 'Cut one'])
    expect(idle.queued).toBeUndefined()
    expect(cut.queued).toBeUndefined()
    expect([cut.cut, cut.held]).toEqual([undefined, undefined])
    // Nothing happens to one that is not paused.
    expect(resume(node('Up', null, { state: 'Idle' }), h)).toBe(false)
  })
  it('one that cannot start says why and still knows that it was in the middle of work', () => {
    const n = node('Cut one', null, { cut: true })
    const broken = {
      ...host(),
      launch: () => {
        throw new Error('The program is missing.')
      }
    }
    expect(wake([n], broken, () => undefined)).toBe(0)
    expect([n.state, n.line, n.cut]).toEqual(['Paused', 'The program is missing.', true])
    expect(n.queued).toBeUndefined()
  })
})

describe('the last picture over a program that opens', () => {
  afterEach(() => vi.useRealTimers())
  it('stays while the program is blank, and leaves one that asks something in its own words', () => {
    vi.useFakeTimers()
    const n = node('Slow one', null, { state: 'Starting', coming: 'opens' })
    const update = vi.fn()
    const feed = uncovers(n, update)
    feed('\u001b[?1049h\u001b[2J\r\n')
    vi.advanceTimersByTime(60000)
    expect(n.coming).toBe('opens')
    feed('\u001b[1mChoose a theme')
    vi.advanceTimersByTime(COVER + 1)
    expect([n.coming, update.mock.calls.length]).toEqual([undefined, 1])
  })
})

it('neither bulk restore nor Continue can bypass a waiting start', () => {
  const rows = team()
  const queued = node('Queued', 'Site', {
    task: { state: 'open', at: 1, waits: { for: 'room', since: 1 } }
  })
  rows.push(queued)
  expect(paused(rows)).not.toContain(queued)
  const h = host()
  queued.held = true
  expect(resume(queued, h)).toBe(true)
  expect(queued.task?.waits).toEqual({ for: 'room', since: 1 })
  expect(queued.held).toBeUndefined()
  expect(h.launched).toEqual([])
})

it('a helper that waited through a restart is an ordinary one once its program opens', () => {
  const waited = { restored: true } as Chat
  opens(waited, false)
  expect(waited.restored).toBe(false)
  const saved = { restored: true } as Chat
  opens(saved, true)
  expect(saved.restored).toBe(true)
})
