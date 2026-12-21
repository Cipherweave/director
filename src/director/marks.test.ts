import { expect, it } from 'vitest'
import { checklist } from './checklist'
import { flags } from './commands'
import { freeFor } from './free-work'
import type { Board, Chat } from './shared'

const chat = (id: string, more: Partial<Chat>) => ({ id, name: id, ...more }) as Chat
const make = () => {
  const manager = chat('web', { parent: 'root', depth: 1 })
  const board = {
    nodes: [chat('root', { depth: 0 }), manager],
    areas: [
      {
        id: 'a',
        name: 'web',
        manager: 'web',
        checks: ['Draw the page', 'Set the price', 'Send it out'].map((text, i) => ({
          id: String(i),
          text,
          state: 'open',
          revision: 0
        }))
      }
    ]
  } as unknown as Board
  const say = (...args: string[]) => checklist(board, manager, flags(args))
  return { board, manager, say, free: () => freeFor(board, manager).map((f) => f.item.text) }
}

it('an item that waits for a person is not free, until it is marked again', () => {
  const { say, free } = make()
  say('--waits', 'Sam: the price', '--item', 'set the price')
  expect(free()).toEqual(['Draw the page', 'Send it out'])
  say('--doing', 'set the price')
  say('--id', '1', '--set', 'open')
  expect(free()).toContain('Set the price')
})

it('an item that comes after another is free once that one is built', () => {
  const { say, free } = make()
  say('--after', 'draw the page', '--item', 'send it out')
  expect(free()).toEqual(['Draw the page', 'Set the price'])
  say('--ready', 'draw the page', '--in', 'v2', '--proof', 'Test passed')
  expect(free()).toContain('Send it out')
})

it('a new item can carry the mark', () => {
  const { say, free, board } = make()
  say('--add', 'Tell the friends', '--after', 'send it out')
  expect(free()).not.toContain('Tell the friends')
  expect(board.areas[0].checks.at(-1)?.after).toBe('send it out')
})
