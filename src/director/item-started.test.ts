// A row that work began on never looks untouched again, whatever happened to its agents.
import { expect, it } from 'vitest'
import { itemWords } from '../shared/agent-map/layers'
import { checklist } from './checklist'
import { flags } from './commands'
import { itemFor } from './item-given'
import { selfSync } from './self-sync'
import { item, node, setup } from './keep-list-fixture'

const run = (s: ReturnType<typeof setup>, ...args: string[]) => checklist(s.board, s.m, flags(args))

function begun() {
  const c = item('Cake')
  const s = setup([c])
  itemFor(s.board, s.m, { item: 'Cake' })(s.h)
  s.m.state = 'Idle'
  return { c, s }
}

it('never begun is "Not started"', () => {
  const c = item('Cake')
  expect(setup([c]).mark(c)).toBe('open')
  expect(itemWords('open', c)).toBe('Not started')
})

it('an interrupted or paused helper leaves it "Started"', () => {
  for (const state of ['Paused', 'Failed', 'Idle'] as const) {
    const { c, s } = begun()
    s.h.state = state
    expect(s.mark(c)).toBe('started')
  }
})

it('stays "Started" after the app is killed: the start is saved with the row', () => {
  const { c, s } = begun()
  const saved = structuredClone(s.board)
  saved.nodes = saved.nodes.filter((n) => n.id !== s.h.id)
  selfSync(saved)
  const row = saved.areas[0].checks[0]
  expect(row.started).toBe(c.started)
  expect(row.started).toBeGreaterThan(0)
})

it('two agents on a row: it is worked on until both stop', () => {
  const { c, s } = begun()
  const b = node('Bo', 'Wedding', { state: 'Working' })
  s.board.nodes.push(b)
  itemFor(s.board, s.m, { item: 'Cake' })(b)
  s.h.state = 'Paused'
  expect(s.mark(c)).toBe('doing')
  b.state = 'Paused'
  expect(s.mark(c)).toBe('started')
})

it('resumed it is worked on again, and then finished', () => {
  const { c, s } = begun()
  s.h.state = 'Paused'
  s.h.state = 'Working'
  expect(s.mark(c)).toBe('doing')
  run(s, '--ready', 'Cake', '--proof', 'Tasted')
  expect(s.mark(c)).toBe('ready')
})

it('unlinked, reopened or failed it does not go back to "Not started"', () => {
  const { c, s } = begun()
  s.h.state = 'Idle'
  run(s, '--unlink', 'Cake', '--agent', 'Ana')
  run(s, '--failed', 'Cake', '--proof', 'Burnt')
  expect(s.mark(c)).toBe('started')
})

it('the manager can set it', () => {
  const c = item('Cake')
  const s = setup([c])
  run(s, '--started', 'Cake')
  expect(s.mark(c)).toBe('started')
})

it('old open rows with an agent or committed work become "Started" once, others not', () => {
  const rows = [
    item('Had agent', { given: ['Gone'] }),
    item('Committed', { builtIn: 'abc1234' }),
    item('New', { assignee: 'Wedding' })
  ]
  const s = setup(rows)
  selfSync(s.board)
  expect(rows.map((c) => s.mark(c))).toEqual(['started', 'started', 'open'])
  expect(selfSync(s.board)).toBe(0)
})
