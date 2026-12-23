import { expect, it } from 'vitest'
import { itemCounts, itemWords } from '../shared/agent-map/layers'
import { checklist } from './checklist'
import { flags } from './commands'
import { itemFor } from './item-given'
import { itemMark, areaAtWork } from './item-state'
import { item, setup } from './keep-list-fixture'
import { selfSync } from './self-sync'

it('failure is saved independently of words, stays still and open until explicit work or finish', () => {
  const c = item('Cake')
  const s = setup([c])
  const run = (...args: string[]) => checklist(s.board, s.m, flags(args))
  itemFor(s.board, s.m, { item: 'Cake' })(s.h)
  run('--failed', 'Cake', '--proof', 'Burnt')
  c.progress = 'A later progress note'
  const saved = JSON.parse(JSON.stringify(s.board))
  selfSync(saved)
  const row = saved.areas[0].checks[0]
  expect(itemMark(saved, saved.areas[0], row)).toBe('failed')
  expect(areaAtWork(saved, saved.areas[0])).toBe(false)
  expect(row.state).toBe('open')
  expect(itemWords('failed', row)).toBe('Failed. Burnt')
  expect(itemCounts(['failed', 'started'])).toBe('1 failed, 1 started')
  run('--started', 'Cake')
  expect(s.mark(c)).toBe('failed')
  run('--doing', 'Cake')
  expect(s.mark(c)).toBe('doing')
  run('--failed', 'Cake', '--proof', 'Burnt again')
  itemFor(s.board, s.m, { item: 'Cake' })(s.h)
  expect(s.mark(c)).toBe('doing')
  run('--failed', 'Cake', '--proof', 'Burnt again')
  run('--ready', 'Cake', '--proof', 'Tasted')
  expect(s.mark(c)).toBe('ready')
})

it('old progress words never manufacture a failure', () => {
  const c = item('Cake', { progress: 'Failed: Burnt', started: 1 })
  expect(setup([c]).mark(c)).toBe('started')
})
