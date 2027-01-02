import { expect, it } from 'vitest'
import { waitsUntil } from './wait-for'

// Seen on 1 January 2027: a row set to wait "until 00:12" at 23:43 was asked about at once.
it('reads a time after midnight, said before it, as tomorrow', () => {
  const said = new Date(2027, 0, 1, 23, 43).getTime()
  expect(waitsUntil('until 00:12', said)).toBe(new Date(2027, 0, 2, 0, 12).getTime())
  expect(waitsUntil('until 23:50', said)).toBe(new Date(2027, 0, 1, 23, 50).getTime())
  // Just missed stays missed, and does not rest for a whole day.
  expect(waitsUntil('until 23:30', said)).toBe(new Date(2027, 0, 1, 23, 30).getTime())
})
