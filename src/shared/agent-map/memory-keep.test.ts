import { afterEach, expect, it } from 'vitest'
import { fit, keepMemory, reserve } from './resources'

const gib = 1024 ** 3
const c = {
  at: 0,
  cpu: 30,
  memory: { free: 3.9 * gib, total: 25.6 * gib },
  windows: { free: 3.9 * gib, total: 25.6 * gib },
  wsl: { free: 8 * gib, total: 10.4 * gib },
  agents: [],
  limits: []
}
afterEach(() => keepMemory(undefined))

it('keeps the default share free until the person chooses', () => {
  expect(reserve(c)).toBeCloseTo(2.6 * gib, -8)
})

it('keeps only the chosen share free: 5% = the computer may fill to 95%', () => {
  keepMemory(5)
  expect(reserve(c)).toBeCloseTo(0.52 * gib, -8)
  expect(fit(c).room).toBeGreaterThan(2)
})

it('ignores a share outside 2 to 50 percent', () => {
  keepMemory(0)
  expect(reserve(c)).toBeCloseTo(2.6 * gib, -8)
})
