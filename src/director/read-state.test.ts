import { expect, it } from 'vitest'
import { due, listKeeper } from './keep-list'
import { apply, released } from './read-apply'
import { parse, reach } from './read-ask'
import type { Board, Chat, View } from './shared'
import type { MapCheck } from '../shared/agent-map/types'

const request = { from: 'You', text: 'Order the blue one', at: 10 }
function setup() {
  const director = {
    id: 'd',
    name: 'Director',
    depth: 0,
    start: 1,
    messages: [request],
    result: { text: 'Ordered and checked', at: 20 }
  } as Chat
  const item: MapCheck = { id: 'a', text: 'Order', revision: 0, state: 'open', created: 2 }
  const board = { nodes: [director], areas: [{ id: 'a', name: 'Orders', checks: [item] }] } as Board
  return { director, board, item }
}

it('pairs an unread answer with the request before it even after a new message arrives', () => {
  const { director } = setup()
  director.messages.push({ from: 'You', at: 30, text: 'The order failed' })
  expect(due(director, 40)?.turn).toMatchObject({ ask: 'Order the blue one', began: 10 })
})

it('does not apply an answer after the person switches off automatic changes', async () => {
  const { director, board, item } = setup()
  director.result!.at = Date.now()
  const view = { board, settings: { keepList: true } } as View
  const result = { items: [{ n: 1, state: 'finished', checked: 'checked', reached: 'Ordered' }] }
  const keeper = listKeeper(
    view,
    async () => ({ text: JSON.stringify(result), spent: { in: 1, out: 1 } }),
    () => {}
  )
  keeper.tick(Date.now())
  view.settings!.keepList = false
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(keeper.busy()).toBe(0)
  expect(item.state).toBe('open')
})

it('does not mark a different release, an unnamed one or a newer change as delivered', () => {
  const { board, item } = setup()
  Object.assign(item, { ready: true, checked: 'Checked', release: 'June mailing', updated: 15 })
  expect(released(board, 'mailing', 'Sent', 20)).toEqual([])
  expect(released(board, 'June mailing', 'Sent', 10)).toEqual([])
  item.release = 'next'
  expect(released(board, 'next', 'Sent', 20)).toEqual([])
})

it('never uses a new item from another section to change a different manager’s work', () => {
  const { board, item } = setup()
  const manager = { id: 'm', parent: 'd', name: 'Kitchen', depth: 1 } as Chat
  board.nodes.push(manager, { id: 'other', parent: 'd', depth: 1 } as Chat)
  board.areas[0].manager = 'other'
  board.areas.push({ id: 'b', name: 'Kitchen', manager: 'm', checks: [] })
  apply(
    board,
    manager,
    reach(board, manager, 20),
    {
      items: [],
      fresh: [{ text: 'Order', state: 'finished', checked: 'checked', reached: 'Ordered' }],
      out: [],
      loose: ''
    },
    { ask: 'Order', answer: 'Ordered and checked', began: 10, at: 20 }
  )
  expect(item.state).toBe('open')
  expect(board.areas[1].checks[0]?.state).toBe('done')
})

function report(ask: string, answer: string, evidence: Record<string, string>) {
  const { director, board, item } = setup()
  const read = parse(JSON.stringify({ items: [{ n: 1, state: 'finished', ...evidence }] }))!
  apply(board, director, reach(board, director, 20), read, {
    ask,
    by: 'You',
    answer,
    began: 10,
    at: 20
  })
  return item
}

it('never treats a quoted request as proof of delivery', () => {
  const ask = 'Write a quiz and check the answers.'
  expect(report(ask, 'I have started.', { words: ask }).state).toBe('open')
  const checked = 'I checked all five answers.'
  const reached = '1. The first answer is Mercury.'
  expect(report(ask, `${reached} ${checked}`, { words: ask, checked, reached }).proof).toBe(
    'Director: “I checked all five answers.” · “1. The first answer is Mercury.”'
  )
  const confirmed = 'I paid the bill myself.'
  expect(report(confirmed, 'Understood.', { confirmed }).proof).toBe(
    'You: “I paid the bill myself.”'
  )
})

it('accepts a quoted saved location for a checked file unless delivery is still pending', () => {
  const ask = 'Save the menu in our folder.'
  const saved = 'The menu is in `our folder/menu.pdf`.'
  const checked = 'I checked every price.'
  const answer = `${saved} ${checked}`
  expect(report(ask, answer, { saved, checked }).state).toBe('done')
  expect(report(ask, answer, { saved: 'another.pdf', checked })).toMatchObject({
    state: 'doing',
    waits: 'Owner: check reported work'
  })
  expect(report(ask, answer, { saved, checked, later: 'next' }).state).toBe('open')
})
