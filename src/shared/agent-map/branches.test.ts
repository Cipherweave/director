import { describe, expect, it } from 'vitest'
import { pairs, placed, reading, GAP, ROW } from './branches'
import { withTasks } from './layers'

type N = { id: string; parent: string | null; agent: string; name: string; retired?: boolean }
const n = (id: string, parent: string | null, extra: Partial<N> = {}): N => ({
  id,
  parent,
  agent: 'claude',
  name: id,
  ...extra
})
const WIDE = 728
const team = (count: number, extra: N[] = []) => [
  n('d', null),
  n('m', 'd'),
  ...Array.from({ length: count }, (_, i) => n(`h${i + 1}`, 'm')),
  ...extra
]
const at = (nodes: N[], width = WIDE) =>
  Object.fromEntries(placed(nodes, width).cells.map((c) => [c.node.id, [c.line, c.side]]))
const branch = (nodes: N[], id: string, width = WIDE) => {
  const b = placed(nodes, width).cells.find((c) => c.node.id === id)!.branch
  return b && [b.kind, b.rows]
}
const read = (nodes: N[], width = WIDE) => reading(placed(nodes, width).cells).map((c) => c.node.id)

describe('two helpers in a row', () => {
  it.each([
    [1, { h1: [2, 0] }, 3],
    [2, { h1: [2, 0], h2: [2, 1] }, 3],
    [3, { h1: [2, 0], h2: [2, 1], h3: [3, 0] }, 4],
    [9, { h7: [5, 0], h8: [5, 1], h9: [6, 0] }, 7]
  ])('%i helpers fill left, right, next row', (count, want, rows) => {
    expect(at(team(count))).toMatchObject({ d: [0, 0], m: [1, 0], ...want })
    expect(placed(team(count), WIDE).rows).toBe(rows)
  })
  it('gives managers a full row and the next manager the first free one', () => {
    const cells = placed(team(3, [n('m2', 'd'), n('x', 'm2')]), WIDE).cells
    const m2 = cells.find((c) => c.node.id === 'm2')!
    expect([m2.line, m2.width]).toEqual([4, { share: 1, px: 0 }])
    expect(m2.branch).toMatchObject({ kind: 'bend', rows: 3 })
  })
  it('both halves end at the edges of the map with the same room between them', () => {
    const [l, r] = placed(team(2), WIDE).cells.slice(2)
    const px = (p: { share: number; px: number }) => p.share * WIDE + p.px
    expect(px(l.left)).toBe(0)
    expect(px(r.left) - px(l.width)).toBe(GAP)
    expect(px(r.left) + px(r.width)).toBe(WIDE)
  })
  it('puts what a helper started under it, in its own half', () => {
    const nodes = team(3, [n('a', 'h1'), n('b', 'h1'), n('c', 'h2')])
    expect(at(nodes)).toMatchObject({
      h1: [2, 0],
      a: [3, 0],
      b: [4, 0],
      h2: [2, 1],
      h3: [5, 0]
    })
    const c = placed(nodes, WIDE).cells.find((x) => x.node.id === 'c')!
    const h2 = placed(nodes, WIDE).cells.find((x) => x.node.id === 'h2')!
    expect([c.line, c.left, c.indent]).toEqual([3, h2.left, h2.indent + 1])
  })
  it('stands one per row where two names could not be read', () => {
    expect([pairs(WIDE, 2), pairs(631, 2)]).toEqual([true, false])
    expect(at(team(3), 600)).toMatchObject({ h1: [2, 0], h2: [3, 0], h3: [4, 0] })
    expect(branch(team(3), 'h3', 600)).toEqual(['bend', 1])
  })
  it('reads left, right, next row, as the arrow keys go', () => {
    expect(read(team(3))).toEqual(['d', 'm', 'h1', 'h2', 'h3'])
    expect(read(team(3, [n('a', 'h1'), n('c', 'h2')]))).toEqual([
      'd',
      'm',
      'h1',
      'h2',
      'a',
      'c',
      'h3'
    ])
  })
})

describe('every line starts at something and ends at a mark', () => {
  const nodes = team(5, [n('a', 'h1'), n('b', 'h1')])
  it('from the mark above, from the one before in the same half, or across for the right half', () => {
    expect(branch(nodes, 'd')).toBeUndefined()
    expect(branch(nodes, 'm')).toEqual(['mark', 1])
    expect(branch(nodes, 'h1')).toEqual(['mark', 1])
    expect(branch(nodes, 'h2')).toEqual(['across', 0])
    // h1 has two under it: h3 and h4 stand three rows lower, and so far their lines reach up.
    expect(branch(nodes, 'h3')).toEqual(['bend', 3])
    expect(branch(nodes, 'h4')).toEqual(['bend', 3])
    expect(branch(nodes, 'a')).toEqual(['mark', 1])
    expect(branch(nodes, 'b')).toEqual(['bend', 1])
  })
  it('never hangs on a row that is leaving', () => {
    const leaving = (id: string) => nodes.map((x) => (x.id === id ? { ...x, retired: true } : x))
    expect(branch(leaving('h1'), 'h3')).toEqual(['mark', 4])
    expect(branch(leaving('h2'), 'h4')).toEqual(['across', 3])
    expect(branch(leaving('h3'), 'h5')).toEqual(['bend', 4])
  })
  it('a row that comes or goes changes only those after it', () => {
    const cells = (list: N[]) => new Map(placed(list, WIDE).cells.map((c) => [c.node.id, c]))
    const [before, after] = [cells(team(4)), cells(team(5))]
    for (const id of ['d', 'm', 'h1', 'h2', 'h3', 'h4']) {
      const { node: _, ...was } = before.get(id)!
      expect(after.get(id)).toMatchObject(was)
    }
  })
  it('hangs whoever lost its parent under the first agent, once', () => {
    expect(read([n('d', null), n('s', 'gone'), n('a', 'd')])).toEqual(['d', 'a', 's'])
    expect([placed([], WIDE), placed([n('d', null)], WIDE).rows, ROW]).toEqual([
      { cells: [], rows: 0 },
      1,
      34
    ])
  })
})

it('a background task stands under its agent before the helpers, three and then how many more', () => {
  const nodes = team(
    1,
    [1, 2, 3, 4, 5].map((i) => n(`t${i}`, 'm', { agent: 'task' }))
  )
  const names = (open?: Set<string>) =>
    reading(placed(withTasks(nodes, open), WIDE).cells).map((c) => c.node.name)
  expect(names()).toEqual(['d', 'm', 't1', 't2', 't3', '2 more', 'h1'])
  expect(names(new Set(['m']))).toContain('t5')
})
