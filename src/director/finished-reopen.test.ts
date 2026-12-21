import { expect, it } from 'vitest'
import { node, reopened } from './comeback-fixture'
import { rest } from './setup'
import { mapBoard } from './board'

it.each(['claude', 'codex'] as const)(
  'keeps a completed %s helper archived when the app closed before retirement',
  (agent) => {
    const result = { text: 'The beds are measured.', at: 1 }
    const view = reopened([
      node('Director', null),
      node('Garden', 'Director', { state: 'Done', agent }),
      node('Beds', 'Garden', {
        state: 'Done',
        agent,
        result,
        task: { state: 'handed in', at: 1 }
      })
    ])
    rest(view)
    const helper = view.board.nodes[2]
    expect(helper.archived).toBe(true)
    expect(helper.conversation).toBe('chat-beds')
    expect(helper.result).toEqual(result)
    expect(helper.messages).toEqual([{ from: 'You', text: 'Hello', at: 1 }])
    expect(mapBoard(view.board, 0).nodes.map((n) => n.id)).toEqual(['Director', 'Garden'])
    expect(view.board.nodes[1].archived).toBeFalsy()
  }
)
