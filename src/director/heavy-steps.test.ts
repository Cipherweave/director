import { afterEach, expect, it } from 'vitest'
import { heavySteps, noteHeavy } from '../main/memory/heavy-steps'
import { fit, keepMemory } from '../shared/agent-map/resources'
import { HEAVY_COST, heavyNeed, noSizes } from './room'

it('takes the size the host learned, else the careful one, and forgets an old list', () => {
  noteHeavy([{ pid: 5, project: '/x', waiting: true, need: 300 }, { pid: 'no' }], 1000)
  expect(heavyNeed(noSizes(), heavySteps(1000))).toBe(300)
  expect(heavySteps(40000)).toEqual([])
  noteHeavy([{ pid: 5, project: '/x', waiting: false, memory: 100 }], 2000)
  expect(heavyNeed(noSizes(), heavySteps(2000))).toBe(HEAVY_COST - 100)
})

const gib = 1024 ** 3
const mib = 1024 ** 2

afterEach(() => keepMemory(undefined))

/** The reading of 12-21 16:58: 6.1 GB available in Ubuntu, 5% kept, 2.3 GB for young agents. */
function agentsThatFit(heavy: number) {
  keepMemory(5)
  return fit(
    { at: 0, wsl: { free: 6.1 * gib, total: 9.7 * gib }, agents: [], limits: [] },
    { size: 1.06 * gib, growth: { ubuntu: 2.3 * gib }, heavy }
  ).room
}
const scan = (need: number) => ({ project: '/x', waiting: false, memory: 5 * mib, need })
const next = { project: '/x', waiting: true, memory: 0, need: 2.5 * gib }

it('does not take room for a step that waits while another one runs', () => {
  // Before: the young scan and the waiting step, 5 GB together, and no room at all.
  expect(agentsThatFit(2.5 * gib - 5 * mib + 2.5 * gib)).toBe(0)
  // While it settles the scan keeps the first guess; then the host plans 1 GB over what it takes.
  expect(heavyNeed(noSizes(), [scan(2.5 * gib), next])).toBe(2.5 * gib - 5 * mib)
  const settled = heavyNeed(noSizes(), [scan(gib + 5 * mib), next])
  expect(settled).toBe(gib)
  expect(agentsThatFit(settled)).toBe(2)
})

it('holds the memory of the step that is next once nothing runs', () => {
  expect(heavyNeed(noSizes(), [next])).toBe(2.5 * gib)
  expect(agentsThatFit(2.5 * gib)).toBeLessThan(agentsThatFit(0))
})

it('adds up steps that grow together', () => {
  const grown = { project: '/x', waiting: false, memory: 2 * gib, need: 3 * gib }
  expect(heavyNeed(noSizes(), [grown, grown, next])).toBe(2 * gib)
})

it('keeps the careful value for a running step nobody can measure', () => {
  expect(heavyNeed(noSizes(), [{ project: '/x', waiting: false }])).toBe(HEAVY_COST)
})
