import { expect, it } from 'vitest'
import { keepHandedIn } from './answer'
import { reloadGate } from './reload-wait'
import { teamNote } from './team-note'
import { chat, manager, MIN, t0, world } from './team-world'
import type { View } from './shared'

it('keeps a completed helper report for the Director independently of its manager receipt and archival', () => {
  const m = manager('Computer')
  const h = chat('Cleanup', m.id, { task: { state: 'handed in', at: t0 } })
  const w = world(m, h)
  w.read(t0)
  keepHandedIn(h, 'Freed 40 GB and checked the remaining files.', t0)
  Object.assign(h, { archived: true, state: 'Done' })
  w.read(t0 + MIN, m)
  const saved = JSON.parse(JSON.stringify(w.board))
  const note = teamNote(saved, saved.nodes[0], t0 + 2 * 86400000)
  expect(note?.text).toContain('Cleanup (under Computer) finished')
  expect(note?.text).toContain('Freed 40 GB and checked the remaining files.')
  note?.read()
  expect(teamNote(saved, saved.nodes[0], t0 + 3 * 86400000)).toBeUndefined()
})

it('reloads a failing manager only when asked, and after its working helpers finish', () => {
  const m = manager('Computer', { state: 'Working', health: { failed: 3 } })
  const h = chat('inside', m.id, { observed: 'process', state: 'Working' })
  const w = world(m, h)
  const refreshed: string[] = []
  const gate = reloadGate(
    { board: w.board } as View,
    (n) => {
      refreshed.push(n.id)
      n.health = undefined
    },
    () => false,
    () => {}
  )
  gate.tick()
  m.state = 'Idle'
  h.state = 'Done'
  gate.tick()
  expect(refreshed).toEqual([])
  m.state = 'Working'
  h.state = 'Working'
  gate.request(m)
  gate.tick()
  expect(refreshed).toEqual([])
  m.state = 'Idle'
  gate.tick()
  expect(refreshed).toEqual([])
  h.state = 'Done'
  gate.tick()
  gate.tick()
  expect(refreshed).toEqual(['Computer'])
})
