import { describe, expect, it } from 'vitest'
import { readBoardFacts } from './board-index'
import * as wait from './reload-wait'
import { truth } from './team'
import type { Board, Chat } from './shared'

// 3,300 agents: sessions, their sub agents several levels deep, some listed before their parent.
function madeUp(size = 3300): Board {
  let seed = 7
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
  const nodes = Array.from({ length: size }, (_, i) => {
    const observed = i > 40 && next(10) < 8
    return {
      id: `a${i}`,
      name: `agent ${i}`,
      // Mostly an earlier one; now and then a later one, which the one pass must treat alike.
      parent: i && next(20) ? `a${next(20) ? next(i) : next(size)}` : undefined,
      observed,
      state: next(3) ? 'Idle' : 'Working',
      archived: !next(15),
      retired: !next(15),
      messages: []
    } as unknown as Chat
  })
  // One id twice, as a damaged record could have.
  if (size > 900) {
    nodes[900].id = nodes[500].id
  }
  return { nodes, areas: [] } as unknown as Board
}

describe('the working helpers of one read batch', () => {
  it('are the same as the search per agent, for every agent', () => {
    const board = madeUp()
    const observed = board.nodes.filter((n) => n.observed)
    let start = performance.now()
    const before = board.nodes.map((n) => wait.workingHelpers(observed, n))
    const slow = performance.now() - start
    start = performance.now()
    const after = readBoardFacts(board, (index) =>
      board.nodes.map((n) => wait.batchWorkingHelpers(index, n))
    )
    const fast = performance.now() - start
    console.log(`search per agent ${slow.toFixed(0)} ms, one pass ${fast.toFixed(0)} ms`)
    expect(before.filter((x) => x.length > 0).length).toBeGreaterThan(100)
    before.forEach((list, i) => expect(after[i].map((x) => x.id)).toEqual(list.map((x) => x.id)))
  })

  it('are not kept for the next batch', () => {
    const board = madeUp(50)
    const top = { id: 'top', messages: [] } as unknown as Chat
    const sub = { id: 'sub', parent: 'top', observed: true, state: 'Working', messages: [] }
    board.nodes.push(top, sub as unknown as Chat)
    expect(truth(board, top)).toBe('background')
    sub.state = 'Idle'
    expect(truth(board, top)).toBe('at prompt')
  })

  it('are asked without searching the list again for every agent', () => {
    const board = madeUp()
    let reads = 0
    for (const n of board.nodes) {
      const parent = n.parent
      Object.defineProperty(n, 'parent', { get: () => (reads++, parent) })
    }
    const start = performance.now()
    readBoardFacts(board, () => board.nodes.forEach((n) => truth(board, n)))
    console.log(`truth for every agent ${(performance.now() - start).toFixed(0)} ms`)
    expect(reads).toBeLessThan(board.nodes.length * 10)
  })
})
