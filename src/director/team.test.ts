import { describe, expect, it } from 'vitest'
import { keepAnswer } from './answer'
import { teamList, teamOne, truth } from './team'
import type { Board, Chat } from './shared'

const now = 1e12
const chat = (id: string, parent: string | null, more: Partial<Chat> = {}) =>
  ({ id, name: id, parent, state: 'Idle', start: now, messages: [], line: '', ...more }) as Chat
const bg = (parent: string) =>
  chat('build', parent, { helper: 'Process', observed: parent, state: 'Working' })
const board = (...nodes: Chat[]) => ({ areas: [], nodes }) as unknown as Board

describe('the true state in one word', () => {
  it.each([
    [{ state: 'Working' as const }, 'working'],
    [{ question: true }, 'waiting for you'],
    [
      { state: 'Paused' as const, cut: true, line: 'Stopped before finishing' },
      'stopped before finishing'
    ],
    [{ state: 'Paused' as const, held: true }, 'paused'],
    [{ task: { state: 'handed in' as const, at: 1 } }, 'handed in'],
    [{}, 'at prompt']
  ])('%j is %s', (more, word) => {
    const h = chat('h', 'd', more)
    expect(truth(board(chat('d', null), h), h)).toBe(word)
  })
  it('a check that runs on after the turn is background work', () => {
    const h = chat('h', 'd')
    expect(teamList(board(chat('d', null), h, bg('h')), chat('d', null))).toMatchObject([
      { name: 'h', state: 'background', doing: 'build', task: 'open', parent: 'd' }
    ])
  })
})

describe('team --name', () => {
  const d = chat('d', null)
  const long = `The disk is free.\n\n${'A longer part. '.repeat(400)}\n\nShall I go on?`
  it('gives the whole last answer, also of one that is closed, and counts as read', async () => {
    const a = chat('Computer', 'd', { kept: true })
    keepAnswer(a, long, now)
    const one = await teamOne(board(d, a), d, 'computer', '')
    expect(one).toMatchObject({ state: 'at prompt', result: { questions: 1, answer: long } })
    expect(a.result!.seen).toEqual(['d'])
    a.archived = true
    expect(await teamOne(board(d, a), d, 'Computer', '')).toMatchObject({ state: 'closed' })
  })
  it('finds what was said before the app kept it, and nobody outside the own team', async () => {
    const a = chat('a', 'd', { messages: [{ from: 'a', text: 'Old words.' }] })
    const nodes = board(d, a, chat('b', 'd'))
    expect((await teamOne(nodes, d, 'a', '')).result?.answer).toBe('Old words.')
    await expect(teamOne(nodes, a, 'b', '')).rejects.toThrow('No agent of your team')
  })
})
