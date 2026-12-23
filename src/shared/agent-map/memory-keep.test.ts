import { afterEach, expect, it } from 'vitest'
import { fit, keepMemory, reserve } from './resources'

const gib = 1024 ** 3
const c = {
  at: 0,
  cpu: 30,
  memory: { free: 5 * gib, total: 32 * gib },
  windows: { free: 5 * gib, total: 32 * gib },
  wsl: { free: 8 * gib, total: 12 * gib },
  agents: [],
  limits: []
}
afterEach(() => keepMemory(undefined))

it('keeps a tenth of each memory free, 1 GB at the most, until the person chooses', () => {
  expect(reserve(c, 'wsl')).toBe(gib)
  expect(reserve({ ...c, wsl: { free: 5 * gib, total: 6 * gib } }, 'wsl')).toBeCloseTo(
    0.6 * gib,
    -6
  )
})

it('keeps as much as other programs were seen to take at once, a quarter at the most', () => {
  expect(reserve(c, 'wsl', { wsl: 2 * gib, windows: 5 * gib })).toBe(2.4 * gib)
  expect(reserve(c, 'wsl', { wsl: 9 * gib })).toBe(3 * gib)
})

it('keeps only the chosen share free: 20% = the computer may fill to 80%', () => {
  keepMemory(20)
  expect(reserve(c, 'wsl')).toBeCloseTo(2.4 * gib, -8)
  expect(fit(c).room).toBeGreaterThan(2)
})

it('ignores a share outside 2 to 50 percent', () => {
  keepMemory(0)
  expect(reserve(c, 'wsl')).toBe(gib)
})
