import { describe, expect, it } from 'vitest'
import { turnNote } from './turn-note'
import { installed, updates } from './updates'
import { flags } from './commands'
import { NOW, item, setup } from './keep-list-fixture'

describe('an update', () => {
  const later = (text: string, release: string, extra = {}) =>
    item(text, { ready: true, maker: 'Ana', checked: 'Tried it twice', release, ...extra })
  it('ticks exactly the items it carries when it is installed', () => {
    const [a, b, c] = [later('A', '2.4'), later('B', '2.5'), later('C', '2.4')]
    const { view, mark } = setup([a, b, c])
    expect([mark(a), mark(b)]).toEqual(['update', 'update'])
    installed([view], { name: '2.4', items: [{ id: 'A', text: 'A' }] })
    expect([mark(a), mark(b), mark(c)]).toEqual(['done', 'update', 'update'])
    expect(a.proof).toBe('Ana: “Tried it twice” Update 2.4 installed.')
  })
  it('does not tick what nobody has checked', () => {
    const a = later('A', '2.4', { checked: undefined })
    const { view, mark } = setup([a])
    installed([view], { name: '2.4', items: [{ id: 'A', text: 'A' }] })
    expect([mark(a), a.reached]).toEqual(['ready', 'Update 2.4 installed.'])
  })
  it('lists its items, and takes those that had no update named', () => {
    const [a, b] = [later('A', '2.4'), later('B', 'next')]
    const { board, d } = setup([a, b])
    const list = (line: string[]) => updates(board, d, flags(line))
    expect(list(['--release', '2.4'])).toMatchObject({ items: [{ id: 'A' }], noUpdateNamed: ['B'] })
    expect(list(['--release', '2.4', '--take', 'next'])).toMatchObject({
      items: [{ id: 'A' }, { id: 'B' }]
    })
    list(['--out', '2.4', '--proof', 'Live since noon'])
    expect([a.state, b.state]).toEqual(['done', 'done'])
  })
  it('is out when the person says so', async () => {
    const a = later('A', 'June mailing')
    const { d, turn } = setup([a, later('B', 'July mailing')])
    await turn(d, 'You', 'The June mailing went out, I got it.', 'Good.', {
      items: [],
      out: [{ update: 'June mailing', words: 'The June mailing went out' }]
    })
    expect(a.proof).toBe('Ana: “Tried it twice” You: “The June mailing went out”')
  })
})

describe('what an agent reads as its turn starts', () => {
  it('sees which news is older than the work, as a fact', () => {
    const cake = item('Cake', {
      given: ['Ana'],
      progress: 'Asking two bakeries',
      updated: NOW - 600000
    })
    const { board, m, h } = setup([cake])
    h.workingSince = NOW - 900000
    const note = turnNote(board, m, true, NOW)!
    expect(note).toContain(
      '- Cake (worked on since its last news, 10 min ago: “Asking two bakeries”)'
    )
    expect(note).not.toContain('--doing')
  })
})
