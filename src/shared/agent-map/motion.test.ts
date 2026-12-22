import { describe, expect, it } from 'vitest'
import { placed, type Halves } from './branches'
import { Motion, type Frame, type Place } from './motion'
import { cuts, pathOf, type Sizes } from './motion-path'
import { at, onward, ramp } from './motion-ramp'

type N = { id: string; parent: string | null }
const z: Sizes = { row: 34, step: 22, turn: 8, snap: (y) => Math.round(y * 34) / 34 }
const team = (...rows: string[]): N[] => [
  { id: 'd', parent: null },
  ...rows.map((x) => ({ id: x.split('<')[0], parent: x.split('<')[1] ?? 'd' }))
]
const lay = (nodes: N[], width: number, halves?: Halves) => {
  const { cells, rows } = placed(nodes, width, halves)
  const more = { edge: 5, from: 5, turn: 0 }
  return {
    rows,
    cells: cells.map((c): Place<N> => ({
      ...c,
      ...more,
      apart: c.side ? width / 2 : 0,
      x: c.left.share * width + c.left.px
    }))
  }
}
type Look = Frame & { all: number; place: Place<N> }
/** Whether two stand beside each other where they are seen: one that slides is not at its place yet. */
function beside(a: Place<N>, b: Place<N>, width: number, ax = 0, bx = 0) {
  const span = (p: Place<N>, dx: number) => [
    p.x + dx + p.indent * 22,
    p.x + dx + p.width.share * width + p.width.px
  ]
  const [one, two] = [span(a, ax), span(b, bx)]
  return one[1] <= two[0] + 1 || two[1] <= one[0] + 1
}
/** Plays teams at their moments, one look every sixtieth of a second. */
function play(width: number, first: N[], ...then: [number, N[]][]) {
  const m = new Motion<N>()
  const halves: Halves = new Map()
  const show = (nodes: N[], t: number, calm = false) => {
    const { cells, rows } = lay(nodes, width, halves)
    m.plan(cells, rows, t, z, { calm })
  }
  show(first, 0)
  const looks: { t: number; rows: Map<string, Look> }[] = []
  const look = (t: number) => {
    const rows = m.frames(t, z).map((f): [string, Look] => {
      const p = m.place(f.id)!
      const rows = f.kind === 'across' ? f.up + 1 : f.up
      return [f.id, { ...f, place: p, all: p.branch ? pathOf(p, rows, z).all : 0 }]
    })
    looks.push({ t, rows: new Map(rows) })
  }
  look(0)
  const left = [...then]
  for (let i = 0; left.length || m.moving((i * 1000) / 60 - 17); i++) {
    const t = (i * 1000) / 60
    m.step(t, z)
    while (left.length && left[0][0] <= i) {
      show(left.shift()![1], t)
    }
    look(t)
    expect(i).toBeLessThan(200)
  }
  return { looks, m, show, halves }
}
/** The same team drawn at once, its helpers in the halves they have by now. */
function atOnce(width: number, nodes: N[], halves: Halves) {
  const m = new Motion<N>()
  const { cells, rows } = lay(nodes, width, new Map(halves))
  m.plan(cells, rows, 0, z, {})
  return new Map(
    m.frames(0, z).map((f): [string, Look] => {
      const p = m.place(f.id)!
      const rows = f.kind === 'across' ? f.up + 1 : f.up
      return [f.id, { ...f, place: p, all: p.branch ? pathOf(p, rows, z).all : 0 }]
    })
  )
}
const full = team('m', 'a<m', 'b<m', 'c<m', 'e<m', 'n', 'x<n', 'y<n', 'o')
const without = (...ids: string[]) => full.filter((n) => !ids.includes(n.id))
const grown = [...full, { id: 'f', parent: 'm' }, { id: 'g', parent: 'n' }]
const cases: [string, N[], ...[number, N[]][]][] = [
  ['one in', full, [0, grown.filter((n) => n.id !== 'g')]],
  ['one out', full, [0, without('e')]],
  ['several in', team('m', 'n'), [0, full]],
  ['one in while another goes', full, [0, [...without('y'), { id: 'f', parent: 'm' }]]],
  ['a stop while it grows', full, [0, grown], [7, full]],
  ['gone and back', full, [0, without('e')], [6, full]],
  ['the first of four goes', full, [0, without('a')]],
  ['the left half empties', full, [0, without('a', 'c')]],
  ['the left half empties and fills again', full, [0, without('a', 'c')], [7, without('c')]],
  ['to another manager', full, [0, full.map((n) => (n.id === 'b' ? { ...n, parent: 'n' } : n))]],
  ['a manager goes with all its helpers', full, [0, without('m', 'a', 'b', 'c', 'e')]],
  [
    'changes faster than the movement',
    team('m', 'n'),
    [0, without('x')],
    [4, full],
    [9, grown],
    [13, without('a')]
  ]
]
describe.each([600, 760, 1100])('a map %i wide', (width) => {
  it.each(cases)(
    '%s: what shows hangs on its whole line, and nothing leaps',
    (_, first, ...then) => {
      const { looks } = play(width, first, ...then)
      for (const [i, { rows }] of looks.entries()) {
        for (const [id, f] of rows) {
          if (f.show > 0 && f.drawn !== undefined) {
            expect(f.drawn, `${id} at look ${i}`).toBeGreaterThanOrEqual(f.all - 0.01)
          }
          const was = looks[i - 1]?.rows.get(id)
          if (was && was.show > 0 && f.show > 0) {
            expect(Math.abs(f.at - was.at) * 34, `${id} at look ${i}`).toBeLessThan(27)
            expect(Math.abs(f.show - was.show)).toBeLessThan(0.36)
          }
        }
      }
    }
  )
  it.each(cases)('%s: ends as if it had been drawn at once', (_, first, ...then) => {
    const { looks, halves } = play(width, first, ...then)
    const want = atOnce(width, then.at(-1)![1], halves)
    const end = looks.at(-1)!.rows
    expect([...end.keys()].toSorted()).toEqual([...want.keys()].toSorted())
    for (const [id, f] of want) {
      expect(end.get(id)).toEqual(f)
    }
  })
})
/** Small steps that are the same in every run. */
function dice(seed: number) {
  let x = seed
  return (n: number) => (x = (x * 48271) % 2147483647) % n
}
it.each([600, 760, 1100])('any team, any change, at any moment, %i wide', (width) => {
  for (let seed = 1; seed <= 60; seed++) {
    const roll = dice(seed * 7919)
    let made = 0
    let now = team('m', 'n')
    const next = () => {
      const parents = now.filter((n) => n.id !== 'd').map((n) => n.id)
      const some = parents[roll(parents.length)]
      const kind = roll(5)
      if (kind < 2 || parents.length < 4) {
        now = [
          ...now,
          ...Array.from({ length: 1 + roll(3) }, () => ({ id: `h${made++}`, parent: some }))
        ]
      } else if (kind === 2) {
        now = [...now, { id: `h${made++}`, parent: 'd' }]
      } else if (kind === 3) {
        const gone = new Set([some])
        for (const n of now) {
          if (gone.has(n.parent ?? '')) {
            gone.add(n.id)
          }
        }
        now = now.filter((n) => !gone.has(n.id))
      } else {
        now = now.map((n) => (n.id.startsWith('h') && n.id === some ? { ...n, parent: 'd' } : n))
      }
      return now
    }
    for (let i = 0; i < 5; i++) {
      next()
    }
    const first = now
    let when = 0
    const then = Array.from({ length: 6 }, (): [number, N[]] => [(when += roll(26)), next()])
    const { looks, halves } = play(width, first, ...then)
    for (const [i, { rows }] of looks.entries()) {
      const seen = [...rows].filter(([, f]) => f.show > 0.05)
      for (const [id, f] of seen) {
        const where = `seed ${seed}, ${id} at look ${i}`
        if (f.drawn !== undefined) {
          expect(f.drawn, where).toBeGreaterThanOrEqual(f.all - 0.01)
        }
        const was = looks[i - 1]?.rows.get(id)
        if (was && was.show > 0.05) {
          // Up to three rows in one frame when a whole block comes or goes; never a whole slide.
          expect(Math.abs(f.at - was.at), where).toBeLessThan(3)
        }
        for (const [other, g] of seen) {
          // Names are never drawn over each other.
          if (id < other && !beside(f.place, g.place, width, f.dx, g.dx)) {
            expect(Math.abs(f.at - g.at), `${where}, ${other}`).toBeGreaterThan(0.58)
          }
        }
      }
    }
    const want = atOnce(width, now, halves)
    expect(new Map([...looks.at(-1)!.rows].toSorted()), `seed ${seed}`).toEqual(
      new Map([...want].toSorted())
    )
  }
})
const staying: [string, N[]][] = [
  ['the first', without('a')],
  ['a middle one', without('b')],
  ['the last', without('e')],
  ['two of one half', without('a', 'c')],
  ['one while another comes', [...without('a'), { id: 'f', parent: 'm' }]]
]
describe.each(staying)('%s goes', (_, after) => {
  it('those that stay are never less than whole, and never go and come again', () => {
    const { looks } = play(760, full, [0, after])
    for (const { id } of after.filter((n) => full.some((x) => x.id === n.id))) {
      for (const [i, { rows }] of looks.entries()) {
        expect(rows.get(id)!.show, `${id} at look ${i}`).toBe(1)
        expect(rows.get(id)!.drawn, `${id} at look ${i}`).toBeUndefined()
      }
    }
  })
})
it('a helper keeps its half, and slides over only when the left half empties', () => {
  const halves: Halves = new Map()
  const sides = (nodes: N[]) =>
    Object.fromEntries(
      placed(nodes, 760, halves)
        .cells.filter((c) => c.node.parent === 'm')
        .map((c) => [c.node.id, c.side])
    )
  expect(sides(full)).toEqual({ a: 0, b: 1, c: 0, e: 1 })
  expect(sides(without('a'))).toEqual({ b: 1, c: 0, e: 1 })
  expect(sides([...without('a'), { id: 'f', parent: 'm' }])).toEqual({ b: 1, c: 0, e: 1, f: 0 })
  expect(sides(without('a', 'c'))).toEqual({ b: 0, e: 0 })
  const { looks } = play(760, full, [0, without('a', 'c')])
  const way = looks.map((l) => l.rows.get('b')!.dx ?? 0)
  expect(Math.max(...way)).toBeGreaterThan(300)
  expect(way.at(-1)).toBe(0)
  for (let i = 1; i < way.length; i++) {
    if (way[i - 1]) {
      expect(Math.abs(way[i] - way[i - 1])).toBeLessThan(60)
    }
  }
})
it('takes about a third of a second', () => {
  for (const [, first, ...then] of cases) {
    const { looks } = play(760, first, ...then)
    const t = looks.at(-1)!.t - (then.at(-1)![0] * 1000) / 60
    expect(t).toBeGreaterThan(90)
    expect(t).toBeLessThan(390)
  }
})
it('stands still when the app starts, when the same team is drawn again, and for a new width', () => {
  const { m, show } = play(760, full)
  expect(m.moving(0)).toBe(false)
  show(
    full.map((n) => ({ ...n })),
    10
  )
  expect(m.moving(10)).toBe(false)
  const { cells, rows } = lay(full, 600)
  m.plan(cells, rows, 20, z, {})
  expect(m.moving(20)).toBe(false)
  expect(m.frames(20, z).every((f) => f.show === 1 && f.drawn === undefined)).toBe(true)
  show(
    team('p').map((n) => ({ ...n, id: `${n.id}2`, parent: n.parent && `${n.parent}2` })),
    30
  )
  expect(m.moving(30)).toBe(false)
})
it('with reduced motion nothing slides and no line grows: what comes and goes only fades', () => {
  const m = new Motion<N>()
  const halves: Halves = new Map()
  const go = (nodes: N[], t: number) => {
    const { cells, rows } = lay(nodes, 760, halves)
    m.plan(cells, rows, t, z, { calm: true })
  }
  go(full, 0)
  go([...without('a'), { id: 'g', parent: 'n' }], 0)
  const places = new Map<string, Set<number>>()
  for (let t = 0; m.moving(t - 17); t += 1000 / 60) {
    m.step(t, z)
    const frames = m.frames(t, z)
    for (const f of frames) {
      expect(f.drawn).toBeUndefined()
      places.set(f.id, (places.get(f.id) ?? new Set()).add(f.at))
      for (const other of frames) {
        if (
          f.id !== other.id &&
          Math.min(f.show, other.show) > 0.05 &&
          !beside(m.place(f.id)!, m.place(other.id)!, 760, f.dx, other.dx)
        ) {
          expect(Math.abs(f.at - other.at)).toBeGreaterThanOrEqual(0.9)
        }
      }
    }
    expect(t).toBeLessThan(300)
  }
  expect(Math.max(...[...places.values()].map((x) => x.size))).toBeLessThanOrEqual(2)
})
it('goes on without a stop when it is cut short, and never past its end', () => {
  const first = ramp(0, 5, 0, 190)
  const next = onward(first, 8, 95, 95, 285)
  const speed = (t: number, r: typeof first) => at(r, t + 0.5) - at(r, t - 0.5)
  expect(at(next, 95)).toBeCloseTo(at(first, 95))
  expect(speed(96, next)).toBeCloseTo(speed(95, first), 2)
  for (let t = 95; t < 290; t++) {
    expect(at(next, t + 1)).toBeGreaterThanOrEqual(at(next, t))
    expect(at(next, t)).toBeLessThanOrEqual(8)
  }
})
it('cuts a line piece by piece from the agent above, and not at all when it is whole', () => {
  const c = { side: 1, indent: 1, edge: 5, from: 5, apart: 300, branch: { indent: 1 } }
  const { parts, all } = pathOf(c, 2, z)
  const none = 'polygon(0 0,0 0,0 0)'
  expect(cuts(c, 2, 0, z)).toEqual({ over: none, turn: none, bend: none })
  expect(cuts(c, 2, parts[1], z)).toEqual({ over: '', turn: none, bend: none })
  expect(cuts(c, 2, parts[2], z)).toEqual({ over: '', turn: '', bend: none })
  expect(cuts(c, 2, all, z)).toBeUndefined()
})
