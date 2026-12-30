import { beforeEach, describe, expect, it } from 'vitest'
import { mapBoard } from './board'
import { checklist } from './checklist'
import { flags } from './commands'
import { itemFor } from './item-given'
import { handIn } from './task'
import { STOPPED } from '../shared/agent-map/layers'
import type { Board, Chat } from './shared'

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
  const give = itemFor(board, boss, more)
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
    const [a, b, c] = ['Header', 'Footer', 'Menu'].map((t) => start(t, { item: t }))
    handIn(a, 'Done it')
    Object.assign(b, { state: 'Paused', cut: true, line: STOPPED })
    c.state = 'Idle'
    expect(rows()).toEqual({ Header: 'doing', Footer: STOPPED, Menu: 'started', Login: 'open' })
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
    handIn(n, 'A part')
    n.state = 'Idle'
    // Nobody at work: no spinner. It comes back when the manager works again.
    expect(rows().Menu).toBe('started')
    boss.state = 'Working'
    expect(rows().Menu).toBe('doing')
  })
  it('a helper started with no row gets none: the app guesses no row', () => {
    start('Payment page')
    expect(rows()).toEqual({ Header: 'open', Footer: 'open', Menu: 'open', Login: 'open' })
  })
  it('with no open item a helper starts and hands in without one; no row is made', () => {
    board.areas[0].checks.forEach((c) => (c.state = 'done'))
    const n = start('Calmer reload message')
    expect(board.areas[0].checks).toHaveLength(4)
    expect(() => handIn(n, 'Done', { build: 'abc123', proof: 'Test passed' })).not.toThrow()
    expect(n.task?.state).toBe('handed in')
    expect(board.areas[0].checks).toHaveLength(4)
  })
  it('a helper that waits for its own command is at work; what still runs after it handed in is not', () => {
    const n = start('Menu', { item: 'Menu' })
    const command = chat('build', n.id, 3, { helper: 'Process', start: Date.now() })
    board.nodes.push(command)
    n.state = 'Idle'
    expect(rows().Menu).toBe('doing')
    command.heard = command.start = Date.now() - 61 * 60000
    expect(rows().Menu).toBe('started')
    command.heard = Date.now() - 59 * 60000
    expect(rows().Menu).toBe('doing')
    handIn(n, 'Done')
    // Handed in and nobody at work on it: no spinner kept by a stored wait.
    expect(rows().Menu).toBe('started')
  })
  it('a manager that waits for its own command keeps the item it marked, and no other', () => {
    board.nodes.push(chat('build', 'm', 2, { helper: 'Process', start: Date.now() }))
    checklist(board, boss, flags(['--doing', 'Menu']))
    expect(rows()).toEqual({ Header: 'open', Footer: 'open', Menu: 'doing', Login: 'open' })
    board.nodes.at(-1)!.retired = true
    // The command ended and the manager is idle: nobody works on it now.
    expect(rows().Menu).toBe('started')
    checklist(board, boss, flags(['--ready', 'Menu', '--in', 'v2', '--proof', 'Test passed']))
    expect(rows().Menu).toBe('ready')
  })
  it('two on one item: built when the last one hands in', () => {
    const [a, b] = [start('One', { item: 'Menu' }), start('Two', { item: 'Menu' })]
    handIn(a, 'Half')
    expect(rows().Menu).toBe('doing')
    handIn(b, 'Rest')
    expect(rows().Menu).toBe('doing')
  })
  it('a finished row given for a last look stays finished: at the start, at a link, and when the helper ends', () => {
    checklist(board, boss, flags(['--ready', 'Menu', '--in', 'v2', '--proof', 'Test passed']))
    const row = board.areas[0].checks[2]
    const before = { ...row }
    const said = () => ({
      ...row,
      given: before.given,
      updated: before.updated,
      revision: before.revision
    })
    const look = start('Last look', { item: 'Menu' })
    expect(rows().Menu).toBe('ready')
    expect(said()).toEqual(before)
    expect(look.workingItem).toBe('Menu')
    handIn(look, 'Looked at it')
    look.state = 'Idle'
    expect(rows().Menu).toBe('ready')
    look.archived = true
    expect(rows().Menu).toBe('ready')
    const second = chat('Second', 'm', 2)
    board.nodes.push(second)
    checklist(board, boss, flags(['--link', 'Menu', '--agent', 'Second']))
    checklist(board, second, flags(['--doing', 'Menu', '--progress', 'Looking']))
    expect(rows().Menu).toBe('ready')
    checklist(board, boss, flags(['--unlink', 'Menu', '--agent', 'Second']))
    expect(rows().Menu).toBe('ready')
    expect(row).toMatchObject({ ready: true, checked: before.checked, builtIn: before.builtIn })
  })
  it('a done row stays done at a link, and only a failure with its reason opens a row again', () => {
    checklist(board, boss, flags(['--done', 'Menu', '--proof', 'Seen live']))
    const h = chat('Look', 'm', 2)
    board.nodes.push(h)
    checklist(board, boss, flags(['--link', 'Menu', '--agent', 'Look']))
    expect(rows().Menu).toBe('done')
    expect(board.areas[0].checks[2].proof).toBe('Seen live')
    checklist(board, boss, flags(['--failed', 'Menu', '--proof', 'It broke']))
    checklist(board, boss, flags(['--link', 'Menu', '--agent', 'Look']))
    expect(rows().Menu).toBe('doing')
  })
  it('marked by the Director it stays with its manager, or with its helper', () => {
    const h = start('Menu', { item: 'Menu' })
    checklist(board, board.nodes[0], flags(['--doing', 'Menu']))
    checklist(board, board.nodes[0], flags(['--doing', 'Login']))
    expect(board.areas[0].checks.map((c) => c.assignee)).toEqual([undefined, undefined, h.id, 'm'])
  })
})
