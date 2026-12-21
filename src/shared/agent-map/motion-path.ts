// A line of the map as one way to walk: how long it is, and which part of it is drawn so far.
export type Sizes = {
  /** Height of a row, one step in, the radius of a corner: whole pixels of the screen. */
  row: number
  step: number
  turn: number
  snap: (rows: number) => number
}
type Line = {
  side: number
  indent: number
  edge: number
  from: number
  apart: number
  branch?: { indent: number }
}
const QUARTER = Math.PI / 2
/** Lengths from the mark of the agent above, `rows` higher: the whole way, and its part before the last corner. */
export function pathOf(c: Line, rows: number, z: Sizes) {
  const arm = QUARTER * z.turn + Math.max(0, z.step - z.turn - c.edge)
  if (!c.side) {
    const trunk = Math.max(0, rows * z.row - c.from - z.turn)
    return { parts: [trunk], trunk, all: trunk + arm }
  }
  const first = z.row / 2 - c.from - z.turn
  const over =
    QUARTER * z.turn + c.apart + (c.indent - 1 - (c.branch?.indent ?? 0)) * z.step - 2 * z.turn
  const down = Math.max(0, (rows - 0.5) * z.row - 2 * z.turn)
  const corner = QUARTER * z.turn
  const trunk = first + over + corner + down
  return { parts: [first, first + over, first + over + corner, trunk], trunk, all: trunk + arm }
}
const NONE = 'polygon(0 0,0 0,0 0)'
const px = (n: number) => `${+n.toFixed(3)}px`
/** Cuts an L (down, round the corner, to the right) after `d` pixels: `down` long, then the corner, then on. */
export function cutL(d: number, down: number, z: Sizes) {
  if (d <= 0) {
    return NONE
  }
  if (d <= down) {
    return `polygon(-1px -1px,${px(z.turn)} -1px,${px(z.turn)} ${px(d)},-1px ${px(d)})`
  }
  const c = `${px(z.turn)} ${px(down)}`
  const round = (d - down) / (QUARTER * z.turn)
  if (round < 1) {
    const far = [1, 0.5, 0].map((x) => {
      const a = round * x * QUARTER
      return `${px(z.turn - 3 * z.turn * Math.cos(a))} ${px(down + 3 * z.turn * Math.sin(a))}`
    })
    return `polygon(-99px -1px,${px(z.turn)} -1px,${c},${far.join()})`
  }
  return `inset(-1px calc(100% - ${px(d - down - QUARTER * z.turn + z.turn)}) -1px -1px)`
}
/** Cuts the corner that comes from the left and turns down. */
export function cutTurn(d: number, z: Sizes) {
  const round = d / (QUARTER * z.turn)
  if (round <= 0) {
    return NONE
  }
  const far = [1, 0.5, 0].map((x) => {
    const a = round * x * QUARTER
    return `${px(3 * z.turn * Math.sin(a))} ${px(z.turn - 3 * z.turn * Math.cos(a))}`
  })
  return `polygon(0 ${px(z.turn)},${far.join()})`
}
/** What shows of each piece of a line when `drawn` pixels of it are there. */
export function cuts(c: Line, rows: number, drawn: number, z: Sizes) {
  const { parts, all } = pathOf(c, rows, z)
  if (drawn >= all - 0.01) {
    return undefined
  }
  if (!c.side) {
    return { bend: cutL(drawn, parts[0], z) }
  }
  return {
    over: drawn >= parts[1] ? '' : cutL(drawn, parts[0], z),
    turn: drawn >= parts[2] ? '' : cutTurn(drawn - parts[1], z),
    bend: cutL(drawn - parts[2], parts[3] - parts[2], z)
  }
}
