import { describe, expect, it } from 'vitest'
import { checklist } from './checklist'
import { matching } from './item-words'
import { turnNote } from './turn-note'
import { itemWords } from '../shared/agent-map/layers'
import { areaAtWork, itemMark } from './item-state'
import { flags } from './commands'
import { mapBoard } from './board'
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: parent ? (parent === 'Director' ? 1 : 2) : 0,
    messages: [],
    ...extra
  }) as Chat
const item = (text: string, extra: Partial<MapCheck> = {}): MapCheck => ({
  id: text,
  text,
  state: 'open',
  revision: 0,
  ...extra
})
function setup(manager: Partial<Chat> = {}, checks: MapCheck[] = []) {
  const d = node('Director', null)
  const m = node('Prices', 'Director', { kept: true, ...manager })
  const board = {
    run: 'r',
    nodes: [d, m],
    areas: [{ id: 'a', name: 'Prices', manager: 'Prices', checks }]
  } as Board
  const run = (n: Chat, line: string) =>
    checklist(board, n, flags((line.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replaceAll('"', ''))))
  return { d, m, board, area: board.areas[0], run }
}

describe('every state of an agent against every state of an item', () => {
  const states: [Partial<Chat>, boolean][] = [
    [{ state: 'Working' }, true],
    [{ state: 'Waiting', outgoing: { text: 'x', from: 'You' } }, true],
    [{ state: 'Paused', reloading: 'Starting' }, true],
    [{ state: 'Idle' }, false],
    [{ state: 'Starting' }, false],
    [{ state: 'Waiting for you', question: true }, false],
    [{ state: 'Waiting', outgoing: { text: 'x', from: 'You', failed: true } }, false],
    [{ state: 'Paused' }, false],
    [{ state: 'Paused', held: true }, false],
    [{ state: 'Failed' }, false],
    [{ state: 'Connection lost' }, false],
    [{ state: 'Stopped' }, false],
    [{ state: 'Done' }, false],
    [{ state: 'Working', archived: true }, false],
    [{ state: 'Working', closing: true }, false]
  ]
  it.each(states)('%j: at work is %s', (state, works) => {
    for (const [check, mark] of [
      [item('x'), 'open'],
      [item('x', { ready: true }), 'ready'],
      [item('x', { state: 'doing' }), works ? 'doing' : 'started'],
      [item('x', { state: 'doing', paused: true }), 'started'],
      [item('x', { state: 'done' }), 'done']
    ] as const) {
      const { board, area } = setup(state, [check])
      expect(itemMark(board, area, check)).toBe(mark)
      expect(areaAtWork(board, area)).toBe(mark === 'doing')
      const shown = mapBoard(board, 1).areas[0]
      expect([shown.working, shown.checks[0].mark]).toEqual([mark === 'doing', mark])
    }
  })
  it('spins a heading only for a row of its own section', () => {
    const { board, area, m } = setup({ state: 'Working' }, [item('x', { state: 'doing' })])
    const other = { id: 'b', name: 'Marks', manager: m.id, checks: [item('y')] }
    board.areas.push(other)
    m.workingItem = 'x'
    expect([areaAtWork(board, area), areaAtWork(board, other)]).toEqual([true, false])
    expect(mapBoard(board, 1).areas.map((a) => a.working)).toEqual([true, false])
  })
  it('keeps the items of a section with whoever manages it now', () => {
    const { board, area, m } = setup({}, [item('x', { state: 'doing', assignee: 'Prices' })])
    m.archived = true
    board.nodes.push(node('New', 'Director', { state: 'Working' }))
    area.manager = 'New'
    expect(itemMark(board, area, area.checks[0])).toBe('doing')
  })
})

describe('what an agent is told, through hooks that run anyway', () => {
  it('gets its open items as a turn starts, with one line that marks one', () => {
    const { board, m, d } = setup({}, [
      item('Late quotes', { state: 'doing', progress: 'Reading' }),
      item('Replay the open'),
      item('Built', { ready: true }),
      item('Old', { state: 'done' })
    ])
    const note = turnNote(board, m)!
    expect(note).toContain('- Late quotes (in work: “Reading”)')
    expect(note).toContain('- Replay the open')
    expect(note).toContain('--doing, --ready or --failed "words of the item"')
    expect(note).not.toContain('Old')
    expect(note.length).toBeLessThan(700)
    // Nobody stands behind the finished one: the Director is the next to look at it.
    expect(turnNote(board, d)).toContain('Finished, waits for your check:\n- Built')
    expect(turnNote(board, node('h', 'Prices'))).toBeUndefined()
  })
})

describe('marking by words', () => {
  const list = [
    item('Late quotes never replace newer ones'),
    item('Replay the market open'),
    item('Open the doors')
  ]
  it('finds the one item that is meant', () => {
    expect(matching(list, 'late quotes').text).toBe(list[0].text)
    expect(matching(list, 'REPLAY the market  open!').text).toBe(list[1].text)
    expect(matching(list, 'replay of the open market').text).toBe(list[1].text)
    expect(() => matching(list, 'something else')).toThrow(/Open items: "Late quotes/)
    expect(() => matching([], 'x')).toThrow(/Add it/)
  })
  it('marks several at once, needs no revision, and never takes another section', () => {
    const { board, area, m, d, run } = setup(
      { state: 'Working' },
      list.map((c) => ({ ...c }))
    )
    board.areas.push({ id: 'b', name: 'Notes', checks: [item('Late quotes in the notes')] })
    run(m, '--doing "late quotes"')
    run(m, '--doing "replay" --progress "Reading"')
    expect(area.checks.map((c) => c.state)).toEqual(['doing', 'doing', 'open'])
    expect(board.areas[1].checks[0].state).toBe('open')
    run(m, '--ready "replay" --in v2 --proof "Focused test passed"')
    expect(area.checks[1]).toMatchObject({
      state: 'open',
      ready: true
    })
    expect(() => run(m, '--done "open the doors"')).toThrow(/proof/)
    // A manager's "done" is still "finished, waiting for the check": only the Director ticks it.
    run(m, '--done "replay" --proof "Ran it"')
    expect(area.checks[1]).toMatchObject({ state: 'open', ready: true })
    run(d, '--done "replay" --proof "Ran it"')
    expect(area.checks[1]).toMatchObject({ state: 'done', ready: undefined, proof: 'Ran it' })
    // Said twice is fine, and the Director may mean any section.
    run(m, '--done "Replay the market open" --proof "Ran it"')
    run(d, '--doing "late quotes never"')
    expect(area.checks[0].state).toBe('doing')
  })
  it('moves a section to another manager, with everything in it, only for the Director', () => {
    const { board, area, m, d, run } = setup({}, [item('x', { state: 'doing' })])
    board.nodes.push(node('Other', 'Director', { kept: true, state: 'Working' }))
    board.areas.push({ id: 'c', name: 'Other', manager: 'Other', checks: [] })
    expect(() => run(m, '--area Prices --manager Other')).toThrow(/Only the Director/)
    run(d, '--area Prices --manager Other')
    expect([area.manager, board.areas.length, itemMark(board, area, area.checks[0])]).toEqual([
      'Other',
      1,
      'doing'
    ])
  })
})

describe('the box shows what is really happening', () => {
  it('of the items a working helper holds, spins only the one it is on', () => {
    const a = item('Windows mode', { state: 'doing', assignee: 'h' })
    const b = item('Works on any computer', { state: 'doing', assignee: 'h', given: ['h'] })
    const { board, area } = setup({ state: 'Idle' }, [a, b])
    board.nodes.push(node('h', 'Prices', { state: 'Working' }))
    expect([itemMark(board, area, a), itemMark(board, area, b)]).toEqual(['doing', 'started'])
    board.nodes.find((n) => n.id === 'h')!.state = 'Idle'
    expect([itemMark(board, area, a), itemMark(board, area, b)]).toEqual(['started', 'started'])
  })
})

describe('work that stopped says so', () => {
  it.each([
    ['Failed', 'failed'],
    ['Connection lost', 'lost its connection'],
    ['Stopped', 'was stopped'],
    ['Waiting for you', 'waits for an answer']
  ])('a helper in %s: its item reads stopped, with the reason', (state, words) => {
    const a = item('Windows mode', { state: 'doing', assignee: 'h', given: ['h'] })
    const { board } = setup({ state: 'Idle' }, [a])
    board.nodes.push(node('h', 'Prices', { state: state as Chat['state'] }))
    const shown = mapBoard(board, 1).areas[0].checks[0]
    expect(shown.mark).toBe('started')
    expect(shown.stopped).toContain(words)
  })
})

describe('an item that waits shows who it waits for', () => {
  const mark = (waits: string, extra: Partial<MapCheck> = {}) => {
    const s = setup({}, [item('x', { state: 'doing', waits, ...extra })])
    s.board.nodes.push(node('Parent manager', 'Director', { kept: true }))
    return { s, mark: itemMark(s.board, s.area, s.area.checks[0]) }
  }
  it('a wait for the person is a question for them, with its words', () => {
    for (const w of [
      "Director: Sam's OK to publish (then: add secret)",
      'Sam: one admin click so Windows lets the other computer in',
      'the person must decide'
    ]) {
      const { s, mark: m } = mark(w)
      expect(m, w).toBe('asks')
      expect(itemWords(m, { ...s.area.checks[0] })).toContain(w)
      const note = turnNote(s.board, s.m)
      expect(note ?? '', w).toContain(w.slice(0, 20))
    }
  })
  it('a wait for another agent is neither work nor a question', () => {
    const { s, mark: m } = mark('Parent manager: enable the flag first')
    expect(m).toBe('started')
    expect(itemWords(m, s.area.checks[0])).toContain('Parent manager: enable')
  })
  it('a wait for the install is no status of its own: the mark comes from who works', () => {
    const { s, mark: m } = mark('install in the next build')
    s.m.state = 'Idle'
    expect(m).not.toBe('asks')
    expect(itemMark(s.board, s.area, s.area.checks[0])).toBe('started')
  })
})
