// A row the Director ticked done stays ticked: a late "ready" from below changes nothing.
import { expect, it } from 'vitest'
import { checklist } from './checklist'
import { flags } from './commands'
import { handIn } from './task'
import { selfSync } from './self-sync'
import { item, setup } from './keep-list-fixture'
import type { Board, Chat } from './shared'

const run = (board: Board, n: Chat, ...args: string[]) => checklist(board, n, flags(args))
const PROOF = ['--proof', 'Tried it']
const ticked = () => {
  const c = item('Cake', { state: 'done', proof: 'Ate it', completed: 7, revision: 3 })
  return { c, s: setup([c]) }
}

it.each([
  ['--ready', 'Cake', ...PROOF],
  ['--ready', 'Cake'],
  ['--done', 'Cake', ...PROOF],
  ['--started', 'Cake'],
  ['--id', 'ID', '--set', 'open'],
  ['--id', 'ID', '--set', 'done', ...PROOF],
  ['--item', 'Cake', '--waits', 'until 2027-01-01'],
  ['--item', 'Cake', '--after', 'Cake'],
  ['--clear-wait', 'Cake'],
  ['--link', 'Cake', '--agent', 'HELPER']
])('%s %s from below changes nothing and says so', (...args) => {
  for (const who of ['m', 'h'] as const) {
    // Only the Director and managers link agents.
    if (who === 'h' && args[0] === '--link') {
      continue
    }
    const { c, s } = ticked()
    const before = structuredClone(c)
    const said = run(
      s.board,
      s[who],
      ...args.map((a) => (a === 'ID' ? c.id : a === 'HELPER' ? s.h.name : a))
    )
    selfSync(s.board)
    expect(c).toEqual(before)
    expect((said as unknown as { note: string }).note).toMatch(/nothing changed/)
    expect(s.board.nodes.filter((n) => n.health?.reopened)).toEqual([])
  }
})

it('a hand-in changes nothing either', () => {
  const { c, s } = ticked()
  const before = structuredClone(c)
  handIn(s.h, 'Baked', { build: 'abc1234', proof: 'Tasted' })
  expect(c).toEqual(before)
})

it.each([
  ['m', ['--doing', 'Cake']],
  ['m', ['--failed', 'Cake', ...PROOF]],
  ['d', ['--id', 'ID', '--set', 'open']],
  ['d', ['--ready', 'Cake', ...PROOF]]
] as const)('%s may still open it with %j', (who, args) => {
  const { c, s } = ticked()
  run(s.board, s[who], ...args.map((a) => (a === 'ID' ? c.id : a)))
  expect(c.state).not.toBe('done')
})
