// Where every row of the map stands and how its line runs, from the data alone: nothing is measured
// but the width of the map, which says whether two helpers fit beside each other.

/** Height of a row, one step in, the room between two cells, the round corner of a line. */
export const ROW = 34
export const STEP = 22
export const GAP = 8
/** What a cell needs beside its indent: mark, logo, time and the room around them, and a name one can read. */
const REST = 148
const NAME = 120

/** A part of the map's width: a share of it and some pixels. */
type Part = { share: number; px: number }
export type Cell<T> = {
  node: T
  level: number
  /** The row it stands in, its left edge and its width. */
  line: number
  left: Part
  width: Part
  /** Steps from the cell's left edge to its mark. */
  indent: number
  /** 1 in the right half of its team. */
  side: 0 | 1
  /** Where its line starts: `rows` above this one, at the mark above, at the bend of the one before it, or across from the left half. */
  branch?: { kind: 'mark' | 'bend' | 'across'; rows: number; indent: number }
}
type Node = { id: string; parent: string | null; retired?: boolean; separateRows?: number }
/** Which half each helper stood in the last time, and under whom. */
export type Halves = Map<string, { under: string; side: 0 | 1 }>

/** Two beside each other only where both names can be read. `indent` is that of the left one, which has the least room. */
export const pairs = (width: number, indent: number) =>
  (width - GAP) / 2 - indent * STEP - REST >= NAME

/**
 * One agent's helpers in their left and right half. A helper stays in the half it has, so that one that
 * comes or goes never sends the others across; a new one fills the shorter half.
 */
function halved<T extends Node>(under: string, helpers: T[], kept: Halves) {
  const side = new Map<string, 0 | 1>()
  const count = [0, 0]
  const take = (id: string, s: 0 | 1) => {
    side.set(id, s)
    count[s]++
  }
  for (const { id } of helpers) {
    const was = kept.get(id)
    if (was?.under === under) {
      take(id, was.side)
    }
  }
  for (const { id } of helpers) {
    if (!side.has(id)) {
      take(id, count[0] <= count[1] ? 0 : 1)
    }
  }
  // With nobody left on the left, the right half moves over: it would stand beside nothing.
  const over = !count[0]
  for (const { id } of helpers) {
    kept.set(id, { under, side: over ? 0 : side.get(id)! })
  }
  return [0, 1].map((s) => helpers.filter((n) => kept.get(n.id)!.side === s))
}

/**
 * The map from top to bottom. The first agent and everyone right under it have a row each. Their
 * helpers fill rows of two, left then right. What a helper started stands under it, in its half.
 * `halves` is what was placed before; it is brought up to date.
 */
export function placed<T extends Node>(nodes: T[], mapWidth: number, halves: Halves = new Map()) {
  const cells: Cell<T>[] = []
  const ids = new Set(nodes.map((n) => n.id))
  const seen = new Set<string>()
  const children = new Map<string, T[]>()
  const strays: T[] = []
  for (const n of nodes) {
    if (n.parent && ids.has(n.parent)) {
      const own = children.get(n.parent)
      if (own) own.push(n)
      else children.set(n.parent, [n])
    } else if (n !== nodes[0]) {
      strays.push(n)
    }
  }
  const px = (w: Part) => w.share * mapWidth + w.px
  /** Places an agent and all under it; gives back the first free row below. */
  const add = (cell: Cell<T>): number => {
    const { node, level, line, left, width, indent } = cell
    seen.add(node.id)
    cells.push(cell)
    const own = (children.get(node.id) ?? []).filter((n) => !seen.has(n.id))
    // Whoever lost its parent still belongs to somebody: the first agent.
    const below = level ? own : [...own, ...strays]
    const two = level > 0 && pairs(px(width), level + 1)
    const half = { share: width.share / 2, px: (width.px - GAP) / 2 }
    const right = { share: left.share + half.share, px: left.px + half.px + GAP }
    const first = line + (node.separateRows ?? 1)
    let end = first
    // The last one of each half that stays: lines never hang on a row that is leaving.
    const before: (Cell<T> | undefined)[] = []
    const put = (n: T, side: 0 | 1, next: number) => {
      const prev = before[side]
      const kind = prev ? 'bend' : side ? 'across' : 'mark'
      const at: Cell<T> = {
        node: n,
        level: level + 1,
        line: next,
        left: side ? right : left,
        width: two ? half : width,
        indent: side ? 1 : indent + 1,
        side,
        branch: { kind, rows: next - (prev?.line ?? (side ? first : line)), indent }
      }
      end = Math.max(end, add(at))
      if (!n.retired) {
        before[side] = at
      }
    }
    const paired = below.filter((n) => !n.separateRows)
    const [lefts, rights] = two ? halved(node.id, paired, halves) : [paired, []]
    for (let i = 0; i < Math.max(lefts.length, rights.length); i++) {
      const next = end
      if (lefts[i]) {
        put(lefts[i], 0, next)
      }
      if (rights[i]) {
        put(rights[i], 1, next)
      }
    }
    for (const n of below) {
      if (n.separateRows) {
        end = add({
          node: n,
          level: level + 1,
          line: end,
          left,
          width,
          indent: indent + 1,
          side: 0
        })
      }
    }
    return end
  }
  const whole = { left: { share: 0, px: 0 }, width: { share: 1, px: 0 } }
  const rows = nodes[0]
    ? add({ node: nodes[0], level: 0, line: 0, indent: 0, side: 0, ...whole })
    : 0
  return { cells, rows }
}

/** The order one reads the map in, and the arrow keys walk it: left, right, next row. */
export const reading = <T>(cells: Cell<T>[]) =>
  cells.toSorted((a, b) => a.line - b.line || a.left.share - b.left.share)
