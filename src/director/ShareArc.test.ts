import { expect, it } from 'vitest'
import { partAtDistance } from './ShareArc'
import type { Part } from '../shared/agent-map/shares'

it('lets the pointer reach a subpixel Director chunk without changing its drawn size', () => {
  const director: Part = { key: 'director', kind: 'director', name: 'Director', percent: 0.001 }
  const rest: Part = { key: 'rest', kind: 'rest', name: 'Other programs', percent: 50 }
  const chunks = [
    { part: director, start: 0, end: 0.001 },
    { part: rest, start: 0.001, end: 50 }
  ]
  expect(partAtDistance(chunks, 0.8, 0.5, true)).toBe(director)
  expect(partAtDistance(chunks, 1.5, 0.5, true)).toBe(rest)
  expect(partAtDistance(chunks, 0.8, 0.5, false)).toBe(rest)
})
