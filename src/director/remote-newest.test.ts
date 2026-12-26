import { expect, it } from 'vitest'
import { newestOf, theirView } from './remote-rules'
import { waitFor } from './wait-for'
import type { View } from './shared'

const agent = (i: number, more = {}) => ({
  id: `n${i}`,
  name: `Agent ${i}`,
  agent: 'claude',
  state: 'Done',
  messages: [],
  archived: true,
  ...more
})
const board = (nodes: object[]) => ({ run: 'r', areas: [], nodes }) as unknown as View['board']
const view = (b: View['board']) => ({ board: b }) as unknown as View

it('a board larger than another computer takes still opens there', () => {
  const nodes = Array.from({ length: 20301 }, (_, i) => agent(i))
  // At work, under an archived one, under another archived one: both old.
  nodes[7] = agent(7, { archived: undefined, parent: 'n5' })
  nodes[5] = agent(5, { parent: 'n2' })
  nodes[0] = agent(0, { archived: undefined })
  const all = board(nodes)
  // From a home computer of 1.3.0 or older it comes whole: this one takes the newest itself.
  expect(theirView(view(all)).board.nodes.map((n) => n.id)).toEqual(
    newestOf(all).nodes.map((n) => n.id)
  )
  const sent = newestOf(all).nodes
  expect(theirView(view(board(sent))).board.nodes).toHaveLength(sent.length)
  expect(sent.length).toBeLessThanOrEqual(5010)
  expect(sent.slice(0, 5).map((n) => n.id)).toEqual(['n0', 'n2', 'n5', 'n7', 'n16000'])
  expect(sent.at(-1)!.id).toBe('n20300')
  const ids = new Set(sent.map((n) => n.id))
  expect(sent.every((n) => !n.parent || ids.has(n.parent))).toBe(true)
  // The board of the home computer keeps every one.
  expect(all.nodes).toHaveLength(20301)
})

it('one more archived agent does not move the whole list, and a small board goes as it is', () => {
  const nodes = Array.from({ length: 9500 }, (_, i) => agent(i))
  const before = newestOf(board(nodes)).nodes
  const after = newestOf(board([...nodes, agent(9500)])).nodes
  expect(after.slice(0, -1)).toEqual(before)
  const small = board(nodes.slice(0, 5000))
  expect(newestOf(small)).toBe(small)
})

it('agents that hang under each other in a ring do not hold it up', () => {
  const nodes = Array.from({ length: 6001 }, (_, i) => agent(i))
  nodes[1] = agent(1, { archived: undefined, parent: 'n2' })
  nodes[2] = agent(2, { parent: 'n1' })
  expect(
    newestOf(board(nodes))
      .nodes.slice(0, 2)
      .map((n) => n.id)
  ).toEqual(['n1', 'n2'])
})

it('an old agent a row waits for goes along, so the row reads the same on both computers', () => {
  const nodes = Array.from({ length: 6001 }, (_, i) => agent(i))
  nodes[3] = agent(3, { name: 'Bolt' })
  nodes[4] = agent(4, { name: 'Site' })
  const waits = 'Bolt: finish the build'
  const checks = [{ id: 'c', text: 'Build', state: 'open', waits }]
  const home = {
    ...board(nodes),
    areas: [{ id: 'a', name: 'Site', manager: 'n4', checks }]
  } as View['board']
  const sent = newestOf(home)
  expect(sent.nodes.slice(0, 2).map((n) => n.name)).toEqual(['Bolt', 'Site'])
  expect(waitFor(home, waits)).toBe('agent')
  expect(waitFor(sent, waits)).toBe('agent')
  expect(waitFor({ nodes: sent.nodes.slice(1) }, waits)).toBe('person')
})

it('takes nothing that is no board, and no more agents at work than it can show', () => {
  const large = (one: unknown, archived?: true) =>
    view(board([...Array.from({ length: 20001 }, (_, i) => agent(i, { archived })), one as object]))
  expect(() => theirView(large(null, true))).toThrow('Not a view.')
  expect(() => theirView(large({ id: 'x', name: 5 }, true))).toThrow('Not a view.')
  expect(() => theirView(large(agent(30000)))).toThrow('Not a board.')
  const twice = [...Array.from({ length: 20001 }, (_, i) => agent(i)), agent(20000)]
  expect(() => theirView(view(board(twice)))).toThrow('Not a board.')
})
