// A made-up board where several rows would turn although only two helpers work. Only the rows
// someone is on may turn; the others that were begun read Started.
import { expect, it } from 'vitest'
import { checklist } from './checklist'
import { flags } from './commands'
import { itemFor } from './item-given'
import { item, node, setup } from './keep-list-fixture'

const SPINS = [
  'Invoices are filed by the month on their own now',
  'Reminder so no one skips meetings'
]
const REMOTE = 'Print labels from the upstairs office'
const AGENTS = 'Always seats as many guests as the garden can hold'
const ANY = 'Reads on any tablet, for every new member'
const CHECK = SPINS[0]
const ALONE = 'A baker never cooks alone on a big order'
const MAC = 'Blue edition of the seed list'
const FLICKER = 'Leak fix for the garden tap'
const SIGNAL = SPINS[1]
const ROOM = 'Space for more boxes counts real shelves'
const NEXT = 'Next booklet folded, checked and posted'
const UNTOUCHED = 'Nobody ever began this one'

function picture() {
  const doing = { state: 'doing' as const }
  const update = (n: number) => ({ ...doing, waits: `Wedding: arrives in box ${n}` })
  const rows = [
    item(REMOTE, update(3)),
    item(AGENTS, doing),
    item(ANY, { given: ['gone'] }),
    item(CHECK),
    item(ALONE, { given: ['gone'] }),
    item(MAC),
    item(FLICKER, { ...doing, assignee: 'Wedding' }),
    item(SIGNAL),
    item(ROOM, update(3)),
    item(NEXT, { ...doing, assignee: 'Wedding' }),
    item(UNTOUCHED)
  ]
  const s = setup(rows)
  const row = (text: string) => rows.find((c) => c.text === text)!
  // One helper is handed several rows, one after the other: it is on the last.
  const builder = s.h
  for (const text of [REMOTE, AGENTS, ANY, MAC, SIGNAL]) {
    itemFor(s.board, s.m, { item: text })(builder)
  }
  row(REMOTE).waits = 'Wedding: arrives in box 3'
  const checker = node('Reader', 'Wedding', { task: { state: 'open', at: 1 } })
  const timer = node('Kettle', 'Wedding', { helper: 'Process' })
  s.board.nodes.push(checker, timer)
  itemFor(s.board, s.m, { item: CHECK })(checker)
  s.m.state = 'Idle'
  s.m.workingItem = row(NEXT).id
  const spinning = () => rows.filter((c) => s.mark(c) === 'doing').map((c) => c.text)
  return { ...s, rows, row, builder, checker, spinning }
}

it('only the rows someone is on spin, one for each helper', () => {
  const s = picture()
  expect(s.spinning()).toEqual(SPINS)
})

it('every row work began on reads Started, and an untouched one stays empty', () => {
  const s = picture()
  const resting = s.rows.filter((c) => !SPINS.includes(c.text) && c.text !== UNTOUCHED)
  expect(resting.map((c) => [c.text, s.mark(c)])).toEqual(resting.map((c) => [c.text, 'started']))
  expect(s.mark(s.row(UNTOUCHED))).toBe('open')
})

it('a helper that marks another of its rows moves its spinner there', () => {
  const s = picture()
  checklist(s.board, s.builder, flags(['--doing', AGENTS]))
  expect(s.spinning()).toEqual([AGENTS, CHECK])
})

it('a manager’s note on a row does not move a helper’s spinner', () => {
  const s = picture()
  checklist(s.board, s.m, flags(['--doing', AGENTS, '--progress', 'Note']))
  expect(s.spinning()).toContain(SIGNAL)
  expect(s.spinning()).not.toContain(MAC)
})

it('saved without saying which row a helper is on, one row of its spins', () => {
  const s = picture()
  s.builder.workingItem = undefined
  s.row(SIGNAL).updated = Date.now() + 1000
  expect(s.spinning()).toContain(SIGNAL)
  expect(s.spinning()).toHaveLength(2)
})

it('when the row a helper was on is finished, one other row of its spins, not all', () => {
  const s = picture()
  checklist(s.board, s.m, flags(['--ready', SIGNAL, '--proof', 'Tried']))
  expect(s.spinning()).toHaveLength(2)
})

it('the manager’s own row spins while the manager is at work, not for a helper on another row', () => {
  const s = picture()
  expect(s.mark(s.row(NEXT))).toBe('started')
  s.m.state = 'Working'
  expect(s.mark(s.row(NEXT))).toBe('doing')
})

it('a command the manager waits for counts once no helper of its works', () => {
  const s = picture()
  s.builder.state = 'Idle'
  s.checker.state = 'Idle'
  expect(s.spinning()).toEqual([NEXT])
})
