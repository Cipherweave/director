import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./signals', () => ({ recorder: () => () => undefined }))
import { CONTINUE, COVER, opens, paused, resume, sleepers, uncovers, wake } from './resume'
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
  const said: [string, string, string][] = []
  return {
    launched,
    said,
    preflight: async () => undefined,
    launch: (n: Chat) => {
      launched.push(n.name)
      n.state = 'Starting'
    },
    say: (n: Chat, text: string, from?: string) => {
      said.push([n.name, text, from ?? 'You'])
      n.state = 'Working'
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
  it('wakes the agent and everything the app paused under it, never what the person paused', () => {
    const nodes = team()
    expect(sleepers(nodes, nodes[0]).map((n) => n.name)).toEqual(['Director', 'Site', 'Worker'])
    // The person continues the one they paused themselves.
    expect(sleepers(nodes, nodes[2]).map((n) => n.name)).toEqual(['Data'])
    // A Director that is already open still wakes what sleeps under it.
    nodes[0].state = 'Idle'
    expect(sleepers(nodes, nodes[0]).map((n) => n.name)).toEqual(['Site', 'Worker'])
  })
  it('opens a session again without a word, and tells one cut off mid turn to go on, once', () => {
    const h = host()
    const idle = node('Idle one', null)
    const cut = node('Cut one', null, { cut: true })
    expect([resume(idle, h), resume(cut, h)]).toEqual([true, true])
    expect(h.launched).toEqual(['Idle one', 'Cut one'])
    expect(idle.queued).toBeUndefined()
    expect(cut.queued?.map((q) => [q.text, q.from])).toEqual([[CONTINUE, 'Director app']])
    expect([cut.cut, cut.held]).toEqual([undefined, undefined])
    // Nothing happens to one that is not paused.
    expect(resume(node('Up', null, { state: 'Idle' }), h)).toBe(false)
  })
  it('a non interactive session is told to go on in the name of the app, never of the person', () => {
    const h = host()
    const n = node('Cut one', null, { cut: true, interactive: false })
    resume(n, h)
    expect(h.said).toEqual([['Cut one', CONTINUE, 'Director app']])
  })
  it('is told once, also when the app ended before the words went in', () => {
    const h = host()
    const n = node('Cut one', null, { cut: true })
    resume(n, h)
    // The app is ended now: the words still wait, and its turn counts as cut again.
    Object.assign(n, { state: 'Paused', cut: true })
    resume(n, h)
    expect(n.queued?.map((q) => q.text)).toEqual([CONTINUE])
  })
  it('one that cannot start says why and still knows that it was in the middle of work', () => {
    const n = node('Cut one', null, { cut: true, cutOff: [{ name: 'Water' }] })
    const broken = {
      ...host(),
      launch: () => {
        throw new Error('The program is missing.')
      }
    }
    expect(wake([n], broken, () => undefined)).toBe(0)
    expect([n.state, n.line, n.cut, n.cutOff]).toEqual([
      'Paused',
      'The program is missing.',
      true,
      [{ name: 'Water' }]
    ])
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

it('neither bulk restore nor Continue can bypass a waiting start or a memory hold', () => {
  const rows = team()
  const queued = node('Queued', 'Site', {
    task: { state: 'open', at: 1, waits: { for: 'room', since: 1 } }
  })
  const resting = node('Resting', 'Site', { rest: { at: 1, why: 'memory', words: 'Low memory' } })
  rows.push(queued, resting)
  for (const list of [paused(rows), sleepers(rows, rows[0])]) {
    expect(list).not.toContain(queued)
    expect(list).not.toContain(resting)
  }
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
