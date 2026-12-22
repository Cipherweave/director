import { expect, it } from 'vitest'
import { waitFor } from './wait-for'

const board = { nodes: [] }
it('a wait that names a thing and states a fact asks nobody', () => {
  expect(waitFor(board, 'Mac: Director has no Mac package yet, so a Mac port is needed')).not.toBe(
    'person'
  )
})
it('a wait that tells a named person what to do asks that person', () => {
  expect(
    waitFor(board, "Sam: turn on remote control in Director's settings, then connect once")
  ).toBe('person')
})
