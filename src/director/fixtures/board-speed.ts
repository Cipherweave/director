import type { Board, Chat } from '../shared'

export function largeBoard(): Board {
  const now = Date.now()
  const nodes = Array.from({ length: 3131 }, (_, i) => ({
    id: `agent-${i}`,
    name: `Worker ${i}`,
    parent: i ? `agent-${i < 12 ? Math.floor((i - 1) / 2) : i % 11}` : undefined,
    agent: 'claude',
    model: 'demo',
    kept: i < 6,
    state: i < 12 ? (i % 3 ? 'Working' : 'Idle') : 'Done',
    archived: i >= 12,
    completedTurn: true,
    ready: true,
    line: 'Working on the sample',
    messages: Array.from({ length: i === 0 ? 4580 : i === 1 ? 2465 : i < 12 ? 5 : 1 }, (_, j) => ({
      key: `message-${i}-${j}`,
      from: j % 2 ? `Worker ${i}` : 'You',
      text: 'Generated sample words for the benchmark. '.repeat(25),
      at: now - j * 1000
    }))
  })) as Chat[]
  const areas = Array.from({ length: 6 }, (_, a) => ({
    id: `area-${a}`,
    name: `Subject ${a}`,
    manager: `agent-${a}`,
    checks: Array.from({ length: 21 }, (_, i) => ({
      id: `item-${a}-${i}`,
      text: `Generated task ${a} ${i}`,
      revision: 1,
      state: i % 5 === 0 ? ('done' as const) : i % 3 === 0 ? ('open' as const) : ('doing' as const),
      assignee: `agent-${a}`,
      given: Array.from({ length: 5 + (i % 15) }, (_, g) => `agent-${12 + (a * 21 + i) * 20 + g}`),
      created: now - 100000,
      updated: now - 10000 + i,
      started: now - 90000
    }))
  }))
  return { run: 'synthetic-speed-board', nodes, areas } as Board
}
