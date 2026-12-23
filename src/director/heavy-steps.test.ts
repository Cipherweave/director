import { expect, it } from 'vitest'
import { heavySteps, noteHeavy } from '../main/memory/heavy-steps'

it('takes the list of a host and forgets an old one', () => {
  noteHeavy([{ pid: 5, project: '/x', waiting: true, need: 300 }, { pid: 'no' }], 1000)
  expect(heavySteps(1000)).toHaveLength(1)
  expect(heavySteps(40000)).toEqual([])
})
