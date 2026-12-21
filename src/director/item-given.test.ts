import { beforeEach, describe, expect, it } from 'vitest'
import { mapBoard } from './board'
import { checklist } from './checklist'
import { flags } from './commands'
import { itemFor } from './item-given'
import { handIn as hand } from './task'
import { STOPPED } from '../shared/agent-map/layers'
import type { Board, Chat } from './shared'

/** Handed in, and its answer was read for the list. */
const handIn: typeof hand = (board, n, result) => {
  const given = hand(board, n, result)
  n.reading = undefined
  return given
}

const chat = (id: string, parent: string | null, depth: number, more: Partial<Chat> = {}) =>
  ({
    id,
    name: id,
    parent,
    depth,
    agent: 'claude',
    state: 'Working',
    messages: [],
    line: '',
    ...more
  }) as unknown as Chat
let board: Board
let boss: Chat
const item = (text: string) => ({ id: text, text, state: 'open' as const, revision: 0 })
const rows = () =>
  Object.fromEntries(
    mapBoard(board, Date.now()).areas[0].checks.map((c) => [c.text, c.stopped ?? c.mark])
  )
function start(title: string, more: { item?: string; add?: string } = {}) {
  const give = itemFor(board, boss, { title, ...more })
  const n = chat(title, 'm', 2, { task: { state: 'open', at: 0 } })
  board.nodes.push(n)
  give(n)
  return n
}
beforeEach(() => {
  boss = chat('m', 'd', 1, { kept: true, state: 'Idle' })
  board = {
    nodes: [chat('d', null, 0, { state: 'Idle' }), boss],
    areas: [
      {
        id: 'a',
        name: 'Web',
        manager: 'm',
        checks: ['Header', 'Footer', 'Menu', 'Login'].map(item)
      }
    ]
  } as unknown as Board
})

describe('an item belongs to the helper started for it', () => {
  it('four helpers on four items: all four spin, also the manager’s own, and nobody marked one', () => {
    for (const t of ['Header', 'Footer', 'Menu', 'Login']) {
      start(`Work on ${t}`, { item: t })
    }
    boss.state = 'Working'
    checklist(board, boss, flags(['--add', 'Plan', '--set', 'doing']))
    expect(rows()).toEqual({
      Header: 'doing',
      Footer: 'doing',
      Menu: 'doing',
      Login: 'doing',
      Plan: 'doing'
    })
  })
  it('handed in waits for review, ended in the middle says stopped, at rest it does not spin', () => {
    const [a, b, c] = ['Header', 'Footer', 'Menu'].map((t) => start(t))
    handIn(board, a, 'Done it')
    Object.assign(b, { state: 'Paused', cut: true, line: STOPPED })
    c.state = 'Idle'
    expect(rows()).toEqual({ Header: 'doing', Footer: STOPPED, Menu: 'open', Login: 'open' })
  })
  it('a wrong name refuses the start with the open ones; --add makes one', () => {
    expect(() => start('x', { item: 'Payment' })).toThrow(/Open items: "Header", "Footer"/)
    start('Colours', { add: 'New colours' })
    expect(Object.keys(rows()).slice(4)).toEqual(['New colours'])
  })
  it('a task no item names helps with the item its manager is on, and the list stays as it is', () => {
    checklist(board, boss, flags(['--doing', 'Menu']))
    const n = start('Payment page')
    expect(rows()).toEqual({ Header: 'open', Footer: 'open', Menu: 'doing', Login: 'open' })
    handIn(board, n, 'A part')
    n.state = 'Idle'
    expect(rows().Menu).toBe('doing')
    boss.state = 'Working'
    expect(rows().Menu).toBe('doing')
  })
  it('a manager that marked none is on its first open item; one with no open item gets a new one', () => {
    start('Payment page')
    expect(rows()).toEqual({ Header: 'doing', Footer: 'open', Menu: 'open', Login: 'open' })
    board.areas[0].checks.forEach((c) => (c.state = 'done'))
    start('Payment page')
    expect(rows()['Payment page']).toBe('doing')
  })
  it('the line made from its task goes when it marks an item itself', () => {
    board.areas[0].checks.forEach((c) => (c.state = 'done'))
    const n = start('Job 7')
    board.areas[0].checks[2].state = 'open'
    checklist(board, n, flags(['--doing', 'Menu']))
    expect(rows()).toEqual({ Header: 'done', Footer: 'done', Menu: 'doing', Login: 'done' })
  })
  it('a helper that waits for its own command is at work; what still runs after it handed in is not', () => {
    const n = start('Menu')
    const command = chat('build', n.id, 3, { helper: 'Process', start: Date.now() })
    board.nodes.push(command)
    n.state = 'Idle'
    expect(rows().Menu).toBe('doing')
    command.heard = command.start = Date.now() - 61 * 60000
    expect(rows().Menu).toBe('open')
    command.heard = Date.now() - 59 * 60000
    expect(rows().Menu).toBe('doing')
    handIn(board, n, 'Done')
    expect(rows().Menu).toBe('doing')
  })
  it('a manager that waits for its own command keeps the item it marked, and no other', () => {
    board.nodes.push(chat('build', 'm', 2, { helper: 'Process', start: Date.now() }))
    checklist(board, boss, flags(['--doing', 'Menu']))
    expect(rows()).toEqual({ Header: 'open', Footer: 'open', Menu: 'doing', Login: 'open' })
    board.nodes.at(-1)!.retired = true
    expect(rows().Menu).toBe('doing')
    checklist(board, boss, flags(['--ready', 'Menu', '--in', 'v2', '--proof', 'Test passed']))
    expect(rows().Menu).toBe('ready')
  })
  it('two on one item: built when the last one hands in', () => {
    const [a, b] = [start('One', { item: 'Menu' }), start('Two', { item: 'Menu' })]
    handIn(board, a, 'Half')
    expect(rows().Menu).toBe('doing')
    handIn(board, b, 'Rest')
    expect(rows().Menu).toBe('doing')
  })
  it('marked by the Director it stays with its manager, or with its helper', () => {
    const h = start('Menu')
    checklist(board, board.nodes[0], flags(['--doing', 'Menu']))
    checklist(board, board.nodes[0], flags(['--doing', 'Login']))
    expect(board.areas[0].checks.map((c) => c.assignee)).toEqual([undefined, undefined, h.id, 'm'])
  })
})
