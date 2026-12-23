import { writeFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { largeBoard } from './fixtures/board-speed'
import { mapBoard } from './board'
import { teamNote } from './team-note'
import { teamList } from './team'
import { freeBy } from './free-work'
import { turnNote } from './turn-note'
import { selfSync } from './self-sync'

test('measures a generated large board through its change readers', () => {
  const board = largeBoard()
  const now = Date.now()
  const agents = board.nodes.slice(0, 12)
  const parts: Record<string, number> = {}
  const time = (name: string, read: () => unknown) => {
    const start = performance.now()
    read()
    parts[name] = performance.now() - start
  }
  time('selfSync', () => selfSync(board, now))
  time('window', () => mapBoard(board, now))
  time('notes', () =>
    agents.forEach((n) => {
      teamNote(board, n, now)
      turnNote(board, n, now)
    })
  )
  time('freeWork', () => freeBy(board, agents))
  time('team', () => teamList(board, agents[0]))
  const total = Object.values(parts).reduce((a, b) => a + b, 0)
  const result = { parts, total, longestBlock: total, bytes: JSON.stringify(board).length }
  writeFileSync(
    process.env.SPEED_RESULT ?? '/tmp/speed3-result.json',
    JSON.stringify(result, null, 2)
  )
  expect(board.nodes).toHaveLength(3131)
}, 120000)
