import { expect, it } from 'vitest'
import { mapBoard } from './board'
import { checklist } from './checklist'
import { flags } from './commands'
import { item } from './keep-list-fixture'
import { teamList } from './team'
import { chat, manager, world } from './team-world'
import { itemFor } from './item-given'
import { rest } from './setup'
import { saveBoard, type Board, type View } from './shared'

it('shows five already-started helpers linked to one row', () => {
  const lead = manager('Lead', { depth: 1 })
  const helpers = Array.from({ length: 5 }, (_, i) =>
    chat(`Reader ${i + 1}`, lead.id, { depth: 2, state: 'Working' })
  )
  const { board } = world(lead, ...helpers)
  const target = item('Read the draft')
  board.areas.push({ id: 'draft', name: 'Draft', manager: lead.id, checks: [target] })
  for (const helper of helpers) {
    checklist(board, lead, flags(['--link', target.text, '--agent', helper.name]))
  }
  const check = (saved: Board) => {
    expect(teamList(saved, lead).map((n) => n.item)).toEqual(helpers.map(() => target.text))
    const visible = mapBoard(saved, Date.now())
    expect(visible.nodes.filter((n) => n.parent === lead.id).map((n) => n.item)).toEqual(
      helpers.map(() => target.text)
    )
    for (const helper of helpers) {
      expect(visible.areas[0].checks[0].detail.linked).toContain(helper.name)
    }
  }
  check(board)
  const saved = JSON.parse(JSON.stringify(saveBoard(board))) as Board
  rest({ board: saved, folder: '/work' } as View)
  check(saved)

  const next = item('Review the changes')
  board.areas[0].checks.push(next)
  const first = helpers[0]
  const list = () => teamList(board, lead)
  checklist(board, lead, flags(['--link', next.text, '--agent', first.name]))
  expect(list()[0]).toMatchObject({
    item: next.text,
    items: [{ text: target.text }, { text: next.text }]
  })
  expect(mapBoard(board, Date.now()).nodes.find((n) => n.id === first.id)).toMatchObject({
    item: next.text,
    linkedItems: [{ id: target.id, text: target.text }]
  })
  checklist(board, lead, flags(['--unlink', target.text, '--agent', first.name]))
  expect(list()[0].items).toEqual([{ id: next.id, text: next.text, state: 'doing' }])
  next.state = 'done'
  expect(list()[0].item).toBeUndefined()
  expect(list()[0].items[0].state).toBe('done')
  first.state = 'Done'
  first.archived = true
  expect(list().some((n) => n.id === first.id)).toBe(false)
  expect(mapBoard(board, Date.now()).areas[0].checks[1].detail.linked).toContain(first.name)
  first.removed = true
  expect(mapBoard(board, Date.now()).areas[0].checks[1].detail.linked).toBeUndefined()
})

it('shows the linked checklist row for a helper assigned when it starts', () => {
  const lead = manager('Lead', { depth: 1 })
  const helper = chat('Reader', lead.id, { depth: 2, state: 'Starting' })
  const { board } = world(lead, helper)
  const target = item('Read the draft')
  board.areas.push({ id: 'draft', name: 'Draft', manager: lead.id, checks: [target] })
  itemFor(board, lead, { item: target.text })(helper)
  expect(teamList(board, lead)[0].item).toBe(target.text)
  const visible = mapBoard(board, Date.now())
  expect(visible.nodes.find((n) => n.id === helper.id)?.item).toBe(target.text)
  expect(visible.areas[0].checks[0].detail.linked).toBe(helper.name)
})
