import { initial, teamOf, validSettings } from './preferences'
import { expect, it } from 'vitest'

it('accepts and preserves settings saved before the team controls were removed', () => {
  const saved = { ...initial, team: 'automatic', atMost: 3, keep: 20, font: 16, memoryFree: 10 }
  const loaded = { ...initial, ...JSON.parse(JSON.stringify(saved)) }
  expect(validSettings(loaded)).toBe(true)
  expect(teamOf(loaded).keep).toBe(20)
  expect({ ...loaded, font: 18 }).toEqual({ ...saved, font: 18 })
})
