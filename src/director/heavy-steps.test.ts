import { expect, it } from 'vitest'
import { heavySteps, noteHeavy } from '../main/memory/heavy-steps'
import { HEAVY_COST, heavyNeed, noSizes } from './room'

it('takes the size the host learned, else the careful one, and forgets an old list', () => {
  noteHeavy([{ pid: 5, project: '/x', waiting: true, need: 300 }, { pid: 'no' }], 1000)
  expect(heavyNeed(noSizes(), heavySteps(1000))).toBe(300)
  expect(heavySteps(40000)).toEqual([])
  noteHeavy([{ pid: 5, project: '/x', waiting: false, memory: 100 }], 2000)
  expect(heavyNeed(noSizes(), heavySteps(2000))).toBe(HEAVY_COST - 100)
})
