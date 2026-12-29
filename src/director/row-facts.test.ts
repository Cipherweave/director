// Two facts beside the manager's line, read from the agents and right again after a restart.
import { describe, expect, it } from 'vitest'
import { mark } from './item-mark'
import { itemFor, joinRow } from './item-given'
import { item, node, setup } from './keep-list-fixture'
import { cutByClose, lineIsOld, STANDS, watchRows } from './row-facts'
import { mapBoard } from './board'
import type { Board, Chat } from './shared'
import type { MapCheck } from '../shared/agent-map/types'

const T0 = Date.now()
function team() {
  const c = item('Cake')
  const s = setup([c])
  s.m.state = 'Idle'
  s.m.workingItem = 'Cake'
  s.board.nodes.splice(2, 1)
  let now = T0
  /** Looks every two seconds, as the app does, for so long. */
  const pass = (ms: number, board: Board = s.board) => {
    for (const end = now + ms; now < end;) {
      now += 2000
      watchRows(board, now)
    }
  }
  const start = (name: string, more: Partial<Chat> = {}) => {
    const h = node(name, 'Wedding', { start: now, task: { state: 'open', at: now }, ...more })
    s.board.nodes.push(h)
    itemFor(s.board, s.m, { item: 'Cake' })(h)
    return h
  }
  const facts = (board: Board = s.board) =>
    (mapBoard(board, now).areas[0].checks[0] as { facts?: object }).facts
  return { ...s, c, pass, start, facts, now: () => now }
}
const last = (c: MapCheck) => c.last && [c.last.who, c.last.what]

describe('the last change on a row', () => {
  it('start, end, coming back and interruption, each within ten seconds', () => {
    const t = team()
    expect(t.facts()).toBeUndefined()
    const ana = t.start('Ana')
    t.pass(8000)
    expect(last(t.c)).toEqual(['Ana', 'started'])
    expect(t.facts()).toMatchObject({ now: 'Ana' })
    ana.state = 'Idle'
    t.pass(8000)
    expect(last(t.c)).toEqual(['Ana', 'stopped working'])
    expect(t.facts()).toMatchObject({ now: '' })
    ana.state = 'Working'
    t.pass(8000)
    expect(last(t.c)).toEqual(['Ana', 'came back'])
    Object.assign(ana, { state: 'Idle', broken: true })
    t.pass(8000)
    expect(last(t.c)).toEqual(['Ana', 'was interrupted'])
    // The row itself is as its manager left it.
    expect(t.c).toMatchObject({ state: 'doing' })
    expect(t.c.progress).toBeUndefined()
  })
  it('a short rest between two steps and a question to the person are no news', () => {
    const t = team()
    const ana = t.start('Ana')
    t.pass(8000)
    const before = structuredClone(t.c.last)
    ana.state = 'Idle'
    t.pass(STANDS - 2000)
    ana.state = 'Working'
    t.pass(8000)
    Object.assign(ana, { state: 'Waiting for you', question: true })
    t.pass(20000)
    expect(t.c.last).toEqual(before)
  })
  it('a manager that rests while its helper works is not named, one that works itself is', () => {
    const t = team()
    t.start('Ana')
    expect(t.facts()).toMatchObject({ now: 'Ana' })
    t.m.state = 'Working'
    expect(t.facts()).toMatchObject({ now: 'Ana, Wedding' })
  })
  it('a helper on another row says nothing here', () => {
    const t = team()
    const ana = t.start('Ana')
    t.pass(8000)
    const before = structuredClone(t.c.last)
    const other = item('Flowers')
    t.board.areas[0].checks.push(other)
    itemFor(t.board, t.m, { item: 'Flowers' })(ana)
    t.pass(8000)
    expect(t.c.last).toEqual(before)
    expect(last(other)).toEqual(['Ana', 'started'])
    expect(t.facts()).toMatchObject({ now: '' })
  })
  it('counts helpers the program started itself, also codex exec, and no plain command', () => {
    const t = team()
    for (const [name, helper] of [
      ['GPT worker', 'Worker'],
      ['Run the tests', 'Process']
    ] as const) {
      const h = node(name, 'Wedding', { helper, observed: name })
      t.board.nodes.push(h)
      if (helper !== 'Process') {
        joinRow(t.board, t.m, h)
      }
    }
    t.pass(8000)
    expect(last(t.c)).toEqual(['GPT worker', 'started'])
  })
  it('one that is gone from the map has stopped working', () => {
    const t = team()
    const ana = t.start('Ana')
    t.pass(8000)
    t.board.nodes.splice(t.board.nodes.indexOf(ana), 1)
    t.pass(8000)
    expect(last(t.c)).toEqual(['Ana', 'stopped working'])
  })
})

it('after a restart it is right again: cut off when the app closed, then back', () => {
  const t = team()
  t.start('Ana')
  t.start('Bo')
  t.pass(8000)
  t.board.nodes.find((n) => n.id === 'Bo')!.state = 'Idle'
  t.pass(8000)
  const closed = t.now() + 1000
  const saved = structuredClone(t.board)
  const ana = saved.nodes.find((n) => n.id === 'Ana')!
  const c = saved.areas[0].checks[0]
  // It is open again and rests before the first look at the rows.
  Object.assign(ana, { state: 'Idle', restored: false })
  cutByClose(saved, closed)
  expect(c.last).toEqual({ who: 'Ana', what: 'was interrupted', at: closed })
  t.pass(10000, saved)
  expect(c.last).toEqual({ who: 'Ana', what: 'was interrupted', at: closed })
  expect(t.facts(saved)).toMatchObject({ now: '' })
  ana.state = 'Working'
  t.pass(8000, saved)
  expect(last(c)).toEqual(['Ana', 'came back'])
  expect(t.facts(saved)).toMatchObject({ now: 'Ana' })
})

describe('the line of the manager', () => {
  const at = (what: NonNullable<MapCheck['last']>['what'], ms: number, more = {}) =>
    lineIsOld(
      item('Cake', { progress: 'Half', said: T0, last: { who: 'Ana', what, at: T0 + ms }, ...more })
    )
  it('is old as soon as something happened after it', () => {
    expect(at('stopped working', 1000)).toBe(true)
    expect(at('was interrupted', 1000)).toBe(true)
    expect(at('came back', 1000)).toBe(true)
    expect(at('stopped working', -1000)).toBe(false)
    expect(at('stopped working', 1000, { state: 'done' })).toBe(false)
    expect(at('stopped working', 1000, { progress: undefined })).toBe(false)
    // Rows from before have only the time they were marked.
    expect(at('stopped working', 1000, { said: undefined, marked: T0 })).toBe(true)
  })
  it('written with the start of a helper it is not old at once', () => {
    expect(at('started', 60000)).toBe(false)
    expect(at('started', 180000)).toBe(true)
  })
  it('a mark without words does not make old words new', () => {
    const t = team()
    mark(t.board, t.m, t.c, 'doing', { progress: 'Half' })
    t.c.said = 5
    mark(t.board, t.m, t.c, 'doing', {})
    expect(t.c.said).toBe(5)
    mark(t.board, t.m, t.c, 'doing', { progress: 'Done but for the icing' })
    expect(t.c.said).toBeGreaterThan(5)
  })
})
