import { expect, it } from 'vitest'
import { checklist } from './checklist'
import { handIn } from './task'
import { restoreItemWork } from './item-state'
import { flags } from './commands'
import { apply, released } from './read-apply'
import { item, setup } from './keep-list-fixture'

const BUILD = 'abc1234'
it('refuses readiness without a build and leaves the item untouched', () => {
  const c = item('Fix', { state: 'doing' })
  const { board, m } = setup([c])
  const before = structuredClone(c)
  expect(() => checklist(board, m, flags(['--ready', 'Fix']))).toThrow(/build.*--in/i)
  expect(c).toEqual(before)
})

it.each([
  { waits: 'Sam: choose a machine' },
  { after: 'Clean machine check' },
  { question: 'Which machine?' }
])('refuses an unresolved wait without clearing it: %j', (waiting) => {
  const c = item('Fix', waiting)
  const { board, m } = setup([c])
  const before = structuredClone(c)
  expect(() => checklist(board, m, flags(['--ready', 'Fix', '--in', BUILD]))).toThrow(/wait|check/i)
  expect(c).toEqual(before)
})

it('accepts a named build only when install is all that remains', () => {
  const c = item('Fix', { state: 'doing' })
  const { board, m, mark } = setup([c])
  checklist(board, m, flags(['--ready', 'Fix', '--in', BUILD, '--proof', 'Focused test passed']))
  expect(c).toMatchObject({ state: 'open', ready: true, builtIn: BUILD })
  expect(c.proof).toBeUndefined()
  expect(mark(c)).toBe('ready')
  expect(() => checklist(board, m, flags(['--done', 'Fix', '--proof', 'Checked']))).toThrow(
    /install/i
  )
})

it('requires the owner and proof to confirm a carried build', () => {
  const c = item('Fix', { builtIn: BUILD, installedIn: 'v2', maker: 'Ana' })
  const { board, m, h, mark } = setup([c])
  expect(mark(c)).toBe('confirm')
  expect(() => checklist(board, h, flags(['--done', 'Fix', '--proof', 'Checked']))).toThrow(
    /owner|Wedding/i
  )
  expect(() => checklist(board, m, flags(['--done', 'Fix']))).toThrow(/proof/)
  checklist(board, m, flags(['--done', 'Fix', '--proof', 'Verified in installed app']))
  expect(c).toMatchObject({ state: 'done', proof: 'Verified in installed app' })
})

it('does not substitute a release report or an automatic answer for owner confirmation', () => {
  const c = item('Fix', {
    builtIn: BUILD,
    installedIn: 'v2',
    ready: true,
    release: 'v2',
    checked: 'Checked'
  })
  const { board, m } = setup([c])
  released(board, 'v2', 'Installed', Date.now())
  apply(
    board,
    m,
    [{ area: board.areas[0], item: c }],
    {
      items: [{ n: 1, state: 'finished', checked: 'Checked', reached: 'Installed' }],
      fresh: [],
      out: [],
      loose: ''
    },
    { ask: 'Check it', answer: 'Checked. Installed.', began: Date.now(), at: Date.now() + 1 }
  )
  expect(c.state).toBe('open')
  expect(c.proof).toBeUndefined()
})

it('requires a passed test as well as a build', () => {
  const c = item('Fix')
  const { board, m } = setup([c])
  expect(() => checklist(board, m, flags(['--ready', 'Fix', '--in', BUILD]))).toThrow(
    /test.*--proof/i
  )
  expect(c.ready).toBeUndefined()
})

it('keeps external waits doing through explicit and id based doing commands', () => {
  const c = item('Fix')
  const { board, m, mark } = setup([c])
  checklist(board, m, flags(['--waits', 'Sam: clean computer', '--item', 'Fix']))
  expect(c).toMatchObject({ state: 'doing', waits: 'Sam: clean computer' })
  m.state = 'Idle'
  expect(mark(c)).toBe('doing')
  checklist(board, m, flags(['--doing', 'Fix']))
  checklist(board, m, flags(['--id', c.id, '--set', 'doing']))
  expect(c.waits).toBe('Sam: clean computer')
  expect(c.ready).toBeUndefined()
  checklist(board, m, flags(['--doing', 'Fix', '--waits', 'Jo: restart']))
  expect(c).toMatchObject({ state: 'doing', waits: 'Jo: restart' })
})

it('never turns a helper report or old unbuilt readiness into the square', () => {
  const c = item('Fix', { assignee: 'Ana' })
  const { board, h, mark } = setup([c])
  handIn(board, h, 'Still needs a clean computer')
  expect(c).toMatchObject({ state: 'doing', waits: 'Owner: check reported work' })
  expect(c.ready).toBeUndefined()
  expect(mark(c)).toBe('doing')
  Object.assign(c, { ready: true, state: 'open', waits: 'Sam: clean computer' })
  restoreItemWork(board)
  expect(c).toMatchObject({ state: 'doing', waits: 'Sam: clean computer' })
  expect(c.ready).toBeUndefined()
})

it('refuses readiness while its agent waits for the person even without a status line', () => {
  const c = item('Fix', { state: 'doing', assignee: 'Wedding' })
  const { board, m } = setup([c])
  Object.assign(m, { question: true, askedAt: Date.now() - 5000, workingItem: c.id, line: '' })
  expect(() =>
    checklist(board, m, flags(['--ready', 'Fix', '--in', BUILD, '--proof', 'Test passed']))
  ).toThrow(/person|waiting/i)
  expect(c.ready).toBeUndefined()
})
