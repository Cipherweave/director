import { expect, test } from 'vitest'
import type { MapArea } from '../shared/agent-map/types'
import { checklist } from './checklist'
import { flags } from './commands'
import { controls } from './control'
import { itemMark, under } from './item-state'
import { phoneView } from './phone-view'
import { assignments } from './readback'
import type { Board, Chat, View } from './shared'
import { teamOne } from './team'

const AGENTS = 4000
const COMMANDS = 2000
const ROWS = 200

/** Made up: 14 open agents, 1,986 closed ones and 2,000 commands under them, 200 rows. */
function large() {
  const nodes = Array.from({ length: AGENTS }, (_, i) => {
    const command = i >= AGENTS - COMMANDS
    return {
      id: `a${i}`,
      name: `Worker ${i}`,
      parent: i ? (i < 5 ? 'a0' : `a${1 + (i % (command ? 13 : 4))}`) : null,
      depth: i ? (i < 5 ? 1 : 2) : 0,
      kept: i > 0 && i < 5,
      agent: 'claude',
      model: '',
      line: '',
      start: 0,
      interactive: true,
      ready: true,
      messages: [],
      state: i < 14 && i % 2 ? 'Working' : 'Idle',
      ...(command ? { helper: 'Process', state: 'Done' } : {}),
      archived: i >= 14
    }
  }) as unknown as Chat[]
  const areas = Array.from({ length: 4 }, (_, a) => ({
    id: `area${a}`,
    name: `Subject ${a}`,
    manager: `a${a + 1}`,
    checks: Array.from({ length: ROWS / 4 }, (_, i) => ({
      id: `r${a}-${i}`,
      text: `Sample row ${a} ${i}`,
      revision: 0,
      state: i % 3 ? 'doing' : 'open',
      assignee: `a${5 + (i % 9)}`,
      given: [`a${5 + (i % 9)}`],
      updated: i
    }))
  })) as MapArea[]
  const board = { run: 'sample', nodes, areas } as Board
  // Only building the index walks the agents with for...of: each walk is one build.
  const count = { builds: 0 }
  Object.defineProperty(nodes, Symbol.iterator, {
    value() {
      count.builds++
      return Array.prototype[Symbol.iterator].call(this)
    }
  })
  return { board, view: { board, folder: '/x' } as View, count }
}

async function measured<T>(name: string, count: { builds: number }, act: () => T) {
  count.builds = 0
  const start = performance.now()
  const result = await act()
  const ms = Math.round((performance.now() - start) * 10) / 10
  console.log(`${name}: ${ms} ms, index built ${count.builds} times`)
  return { result, builds: count.builds }
}
const said = (line: string) => flags(line.split(' ').filter(Boolean))
const control = (view: View) => controls(view, { update: () => {}, changing: () => false } as never)

test('moving a helper reads the board once and moves exactly those under it', async () => {
  const { board, view, count } = large()
  const n = board.nodes[5]
  const below = new Set(board.nodes.filter((x) => x.id === n.id || x.parent === n.id))
  // Closed agents under the closed or open ones it holds are reached at any depth.
  for (const x of board.nodes) {
    if ([...below].some((b) => b.id === x.parent)) {
      below.add(x)
    }
  }
  expect(below.size).toBeGreaterThan(100)
  const depths = board.nodes.map((x) => x.depth)
  // One level deeper than now, so a wrong or a missed agent shows.
  board.nodes[3].depth = 2
  const { result, builds } = await measured('move', count, () =>
    control(view).route(board.nodes[0], 'worker-move', flags(['--id', 'a5', '--under', 'Worker 3']))
  )
  expect(result).toEqual({ moved: 'Worker 5', under: 'Worker 3' })
  expect(n.parent).toBe('a3')
  board.nodes.forEach((x, i) =>
    expect(x.depth, x.id).toBe(i === 3 ? 2 : depths[i] + (below.has(x) ? 1 : 0))
  )
  // One for whom the command means, one for who moves along.
  expect.soft(builds).toBeLessThanOrEqual(2)
})

test('a command by name reads the board once, however many agents have that name', async () => {
  const { board, view, count } = large()
  for (const x of board.nodes.slice(5)) {
    x.name = 'Same'
    x.archived = false
  }
  const { result, builds } = await measured('name', count, () => {
    try {
      return control(view).route(board.nodes[0], 'worker-pause', said('--name Same'))
    } catch (err) {
      return (err as Error).message
    }
  })
  expect(result).toBe('3995 agents have that name. Use --id.')
  expect.soft(builds).toBe(1)
})

test('the checklist and the phone read the board once for all rows', async () => {
  const { board, view, count } = large()
  const marks = board.areas.map((a) => a.checks.map((c) => itemMark(board, a, c)))
  expect(new Set(marks.flat()).size).toBeGreaterThan(1)
  const list = await measured('checklist', count, () => checklist(board, board.nodes[0], said('')))
  expect((list.result as MapArea[]).map((a) => a.checks.map((c) => 'mark' in c && c.mark))).toEqual(
    marks
  )
  expect.soft(list.builds).toBe(1)
  const phone = await measured('phone', count, () => phoneView(view))
  expect(phone.result.list.map((a) => a.items.map((c) => c.mark))).toEqual(marks)
  // Its walk over the open agents uses a list of its own.
  expect.soft(phone.builds).toBe(1)
})

test('one agent by name and the handover facts read the board a fixed number of times', async () => {
  const { board, count } = large()
  const top = board.nodes[0]
  for (const x of board.nodes.slice(5, AGENTS - COMMANDS)) {
    x.name = 'Same'
  }
  const wanted = board.nodes.findLast((x) => x.name === 'Same' && !x.archived)!
  const one = await measured('one agent', count, () => teamOne(board, top, 'Same', '/x'))
  expect(one.result).toMatchObject({ name: 'Same', parent: `Worker ${wanted.parent!.slice(1)}` })
  expect.soft(one.builds).toBeLessThanOrEqual(2)
  for (const x of board.nodes) {
    x.archived = false
  }
  const n = board.nodes[1]
  const mine = board.nodes.filter((x) => x !== n && !x.helper && x.parent === n.id)
  expect(mine.every((x) => under(board, x, n.id))).toBe(true)
  const facts = await measured('handover', count, () => assignments(board, n))
  expect(facts.result.helpers).toHaveLength(mine.length)
  expect.soft(facts.builds).toBe(1)
})
