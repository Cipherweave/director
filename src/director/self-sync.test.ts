// Every stored claim ends by itself.
// Each case goes through the pass every command ends with, or a checklist command.
import { describe, expect, it } from 'vitest'
import { checklist } from './checklist'
import { flags } from './commands'
import { selfSync } from './self-sync'
import type { Chat } from './shared'
import { NOW, item, node, setup } from './keep-list-fixture'

const say = (n: Chat, from: string, text: string, at: number) =>
  n.messages.push({ from, text, at } as Chat['messages'][0])
const report = (n: Chat, text: string, at: number) => {
  n.result = { text, at } as Chat['result']
  n.state = 'Idle'
}

describe('a wait for the person ends by itself', () => {
  it('First public download: the secret was set and said, the "?" goes', () => {
    const dl = item('First public download', { state: 'doing', assignee: 'Wedding' })
    const { board, m, d, mark } = setup([dl])
    checklist(board, m, flags(['--waits', 'Sam: add the repository secret', '--item', 'First']))
    expect(mark(dl)).toBe('asks')
    selfSync(board, NOW)
    // Nothing happened yet: the wait holds, the tick changes nothing.
    expect(mark(dl)).toBe('asks')
    say(d, 'You', 'I added the repository secret just now.', Date.now() + 1000)
    selfSync(board, NOW)
    expect(dl.waits).toBeUndefined()
    expect(mark(dl)).not.toBe('asks')
  })

  it('an older wait with no setter recorded ends when its owner reports again without it', () => {
    const dl = item('First public download', {
      state: 'doing',
      assignee: 'Wedding',
      waits: 'Sam: add the repository secret',
      updated: NOW - 600000
    })
    const { board, m, mark } = setup([dl])
    m.state = 'Idle'
    expect(mark(dl)).toBe('asks')
    // The turn in which the wait was set ends: that is no new report.
    report(m, 'Waiting for the secret.', NOW - 590000)
    selfSync(board, NOW)
    expect(mark(dl)).toBe('asks')
    // A new message, a new turn, a report that no longer says it.
    say(m, 'Director', 'Go on with the release.', NOW - 300000)
    report(m, 'The release workflow ran and the files are up.', NOW - 200000)
    selfSync(board, NOW)
    expect(dl.waits).toBeUndefined()
    expect(mark(dl)).not.toBe('asks')
  })

  it('never outlives the agent that set it', () => {
    const c = item('Fix', { state: 'doing' })
    const { board, h, mark } = setup([c])
    checklist(board, h, flags(['--waits', 'Sam: clean computer', '--item', 'Fix']))
    expect(c.waitsBy).toBe(h.id)
    expect(mark(c)).toBe('asks')
    h.archived = true
    selfSync(board, NOW)
    expect(c.waits).toBeUndefined()
  })

  it('holds while nobody answered and its setter said nothing new', () => {
    const c = item('Fix', { state: 'doing' })
    const { board, m, mark } = setup([c])
    checklist(board, m, flags(['--waits', 'Sam: clean computer', '--item', 'Fix']))
    report(m, 'Waiting for Sam.', Date.now() + 10)
    say(board.nodes[0], 'You', 'How is the weather?', Date.now() + 20)
    selfSync(board, NOW)
    expect(c.waits).toBe('Sam: clean computer')
    expect(mark(c)).toBe('asks')
  })
})

describe('a manager clears a wait directly, in any state', () => {
  it.each([
    [['--clear-wait', 'Fix']],
    [['--clear-wait', '--item', 'Fix']],
    [['--waits', 'none', '--item', 'Fix']],
    [['--waits', '', '--item', 'Fix']],
    [['--waits', '--item', 'Fix']]
  ])('%j', (args) => {
    const c = item('Fix', { state: 'doing' })
    const { board, m } = setup([c])
    checklist(board, m, flags(['--waits', 'Sam: clean computer', '--item', 'Fix']))
    checklist(board, m, flags(args))
    expect(c.waits).toBeUndefined()
    expect(c.state).toBe('doing')
  })

  it('also by id, and together with a mark', () => {
    const c = item('Fix', { state: 'doing', waits: 'Sam: clean computer' })
    const { board, m } = setup([c])
    checklist(board, m, flags(['--id', c.id, '--clear-wait']))
    expect(c).toMatchObject({ state: 'doing' })
    expect(c.waits).toBeUndefined()
    c.waits = 'Sam: clean computer'
    checklist(board, m, flags(['--doing', 'Fix', '--clear-wait']))
    expect(c.waits).toBeUndefined()
  })

  it('a wait must say who it waits for', () => {
    const c = item('Fix', { state: 'doing' })
    const { board, m } = setup([c])
    expect(() => checklist(board, m, flags(['--waits', 'flaky tests', '--item', 'Fix']))).toThrow(
      /who it waits for/
    )
    expect(() =>
      checklist(board, m, flags(['--waits', 'install in the next build', '--item', 'Fix']))
    ).toThrow(/--ready/)
  })
})

describe('a wait for an agent or a time ends when that comes', () => {
  it('ends when the agent hands in, and when it is gone', () => {
    const c = item('Ship', { state: 'doing' })
    const { board, m } = setup([c])
    const b = node('Builder', 'Wedding', { task: { state: 'open', at: NOW } })
    board.nodes.push(b)
    checklist(board, m, flags(['--waits', 'Builder: merge first', '--item', 'Ship']))
    selfSync(board, NOW)
    expect(c.waits).toBe('Builder: merge first')
    b.task = { state: 'handed in', at: Date.now() + 1000 } as Chat['task']
    selfSync(board, NOW)
    expect(c.waits).toBeUndefined()

    checklist(board, m, flags(['--waits', 'Builder: merge again', '--item', 'Ship']))
    b.task = { state: 'open', at: NOW } as Chat['task']
    b.state = 'Working'
    selfSync(board, NOW)
    expect(c.waits).toBe('Builder: merge again')
    b.removed = true
    selfSync(board, NOW)
    expect(c.waits).toBeUndefined()
  })

  it('ends when its time comes', () => {
    const c = item('Ship', { state: 'doing' })
    const { board, m, mark } = setup([c])
    checklist(board, m, flags(['--waits', 'until 2099-01-01', '--item', 'Ship']))
    selfSync(board, NOW)
    expect(c.waits).toBe('until 2099-01-01')
    expect(mark(c)).toBe('started')
    selfSync(board, Date.parse('2099-01-02'))
    expect(c.waits).toBeUndefined()
  })
})
