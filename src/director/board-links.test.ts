import { describe, expect, it } from 'vitest'
import { mapBoard } from './board'
import { itemOwner } from './item-state'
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
    depth: parent ? (parent === 'D' ? 1 : 2) : 0,
    messages: [],
    ...extra
  }) as Chat
const item = (id: string, extra: Partial<MapCheck> = {}): MapCheck => ({
  id,
  text: id,
  state: 'doing',
  revision: 0,
  ...extra
})
function setup() {
  const board = {
    run: 'r',
    nodes: [
      node('D', null, { state: 'Working' }),
      node('M1', 'D', { kept: true, state: 'Working' }),
      node('M2', 'D', { kept: true, state: 'Working' }),
      node('H1', 'M1', { state: 'Working' }),
      node('H2', 'M2', { state: 'Working' })
    ],
    areas: [
      { id: 'a', name: 'One', manager: 'M1', checks: [item('i1', { assignee: 'H1' }), item('i2')] },
      {
        id: 'b',
        name: 'Two',
        manager: 'M2',
        checks: [item('i3', { assignee: 'H2' }), item('i4', { state: 'open' })]
      }
    ]
  } as Board
  const seen = () => {
    const v = mapBoard(board, 0)
    return {
      by: Object.fromEntries(v.areas.flatMap((a) => a.checks.map((c) => [c.id, c.by]))),
      lights: Object.fromEntries(v.nodes.map((n) => [n.id, n.lights]))
    }
  }
  return { board, seen }
}

describe('what lights with what', () => {
  it('names the owner of an item being worked on, and nobody for the rest', () => {
    const { by } = setup().seen()
    expect(by).toEqual({ i1: 'H1', i2: 'M1', i3: 'H2', i4: undefined })
  })
  it('a helper lights its own item, a manager also its helpers, the Director only its own', () => {
    const { lights } = setup().seen()
    expect(lights).toEqual({ D: [], M1: ['i1', 'i2'], M2: ['i3'], H1: ['i1'], H2: ['i3'] })
  })
  it('an item of an agent that is not at work lights nothing', () => {
    const { board, seen } = setup()
    board.nodes[3].state = 'Idle'
    expect(seen().by.i1).toBeUndefined()
    expect(seen().lights.M1).toEqual(['i2'])
    board.nodes[1].state = 'Idle'
    expect(seen().by.i2).toBeUndefined()
    expect(seen().lights.M1).toEqual([])
  })
  it('returns a moved helper item to its manager without marking two items as current', () => {
    const { board, seen } = setup()
    board.nodes[3].parent = 'M2'
    board.nodes[1].name = 'Renamed'
    board.nodes[1].workingItem = 'i2'
    const { by, lights } = seen()
    expect(itemOwner(board, board.areas[0], board.areas[0].checks[0])?.id).toBe('M1')
    expect(by.i1).toBeUndefined()
    expect(by.i2).toBe('M1')
    expect(lights.H1).toEqual([])
    expect(lights.M1).toEqual(['i2'])
    expect(lights.M2).toEqual(['i3'])
  })
})

describe('the detail card', () => {
  it('says nothing twice: no description that is the name, no manager that is the section', () => {
    const board = {
      run: 'r',
      nodes: [node('D', null), node('m', 'D', { kept: true, name: 'Prices' })],
      areas: [
        {
          id: 'a',
          name: 'Prices',
          manager: 'm',
          checks: [item('Late quotes'), item('Old', { why: 'Check it', doneWhen: 'Seen twice' })]
        }
      ]
    } as unknown as Board
    const [bare, told] = mapBoard(board, 1).areas[0].checks.map((c) => c.detail)
    expect(bare).toMatchObject({ meta: 'Prices', what: '', done: '' })
    expect(told).toMatchObject({ meta: 'Prices', what: 'Check it', done: 'Seen twice' })
  })
})
