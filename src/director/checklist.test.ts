import { describe, expect, it } from 'vitest'
import { checklist, matching, nudge, NUDGE } from './checklist'
import { turnNote } from './turn-note'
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
      [item('x', { state: 'doing' }), works ? 'doing' : 'open'],
      [item('x', { state: 'doing', paused: true }), 'open'],
      [item('x', { state: 'done' }), 'done']
    ] as const) {
      const { board, area } = setup(state, [check])
      expect(itemMark(board, area, check)).toBe(mark)
      expect(areaAtWork(board, area)).toBe(works)
      const shown = mapBoard(board, 1).areas[0]
      expect([shown.working, shown.checks[0].mark]).toEqual([works, mark])
    }
  })
  it('counts an unrelated helper for its section, not for the manager’s item', () => {
    const { board, area } = setup({}, [item('x', { state: 'doing' })])
    const helper = node('h', 'Prices', { state: 'Working', helper: 'Process' })
    board.nodes.push(helper)
    expect(areaAtWork(board, area)).toBe(false)
    helper.helper = undefined
    expect([areaAtWork(board, area), itemMark(board, area, area.checks[0])]).toEqual([true, 'open'])
    helper.state = 'Waiting for you'
    expect(areaAtWork(board, area)).toBe(false)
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
    expect(note).toContain('--doing "words of the item"')
    expect(note).not.toContain('Old')
    expect(note.length).toBeLessThan(700)
    // Nobody stands behind the finished one: the Director is the next to look at it.
    expect(turnNote(board, d)).toContain('Finished, waits for your check:\n- Built')
    expect(turnNote(board, node('h', 'Prices'))).toBeUndefined()
  })
  it('is asked once a minute while nothing is marked, and never once something is', () => {
    const { board, m, run } = setup({ state: 'Working', workingSince: 1000 }, [
      item('Replay "the" open'),
      item('Late quotes')
    ])
    expect(nudge(board, m, 1000 + NUDGE - 1)).toBeUndefined()
    const line = nudge(board, m, 1000 + NUDGE)!
    expect(line).toContain(
      'Mark the item you are working on: director orchestration checklist --doing "Replay the open"'
    )
    expect(nudge(board, m, 1000 + 2 * NUDGE - 1)).toBeUndefined()
    expect(nudge(board, m, 1000 + 2 * NUDGE)).toBeTruthy()
    run(m, '--doing "Replay the open"')
    expect(nudge(board, m, Date.now() + 10 * NUDGE)).toBeUndefined()
  })
  it('never has to mark its only open item: the app does it after a minute', () => {
    const { board, m } = setup({ state: 'Working', workingSince: 1000 }, [
      item('Summary of the notes'),
      item('Built', { ready: true }),
      item('Old', { state: 'done' })
    ])
    expect(nudge(board, m, 1000 + NUDGE - 1)).toBeUndefined()
    expect(board.areas[0].checks[0].state).toBe('open')
    expect(nudge(board, m, 1000 + NUDGE)).toContain('marked "Summary of the notes"')
    expect(board.areas[0].checks.map((c) => c.state)).toEqual(['doing', 'open', 'done'])
    expect(nudge(board, m, Date.now() + 10 * NUDGE)).toBeUndefined()
  })
  it('is asked to add an item when none is left', () => {
    const { board, m, run } = setup({ state: 'Working', workingSince: 1 })
    expect(nudge(board, m, NUDGE + 1)).toContain('--add "what you are doing" --set doing')
    run(m, '--add "Compare the clocks" --set doing')
    expect(board.areas[0].checks[0]).toMatchObject({ text: 'Compare the clocks', state: 'doing' })
    // The Director talks with the person too: no list of its own, no question about it.
    expect(nudge(board, { ...board.nodes[0], workingSince: 1 } as Chat, 9 * NUDGE)).toBeUndefined()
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
      ready: true,
      progress: 'Built and tested, waiting for installation'
    })
    expect(() => run(m, '--done "replay"')).toThrow(/proof/)
    area.checks[1].installedIn = 'v2'
    run(m, '--done "replay" --proof "Ran it"')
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
