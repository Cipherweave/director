import { expect, it, vi } from 'vitest'
vi.mock('./usage', () => ({ measure: async () => ({}) }))
vi.mock('./catalog', () => ({ models: () => [] }))
import { executor } from './session-commands'
import type { View } from './shared'

it.each(['team-size', 'manager-attach', 'task-update'])(
  '%s reports that it was removed without changing the session',
  async (op) => {
    const settings = { team: 'automatic', atMost: 5, keep: 15 }
    const actor = { id: 'a', depth: 0, line: 'Ready' }
    const view = { settings, board: { nodes: [actor], areas: [] } } as unknown as View
    const update = vi.fn()
    const team = vi.fn()
    const run = executor(
      view,
      new Map([['a', { token: 't' }]]) as never,
      new Set(),
      () => false,
      team,
      update
    )
    await expect(run(['orchestration', op, '--force'], 't')).rejects.toThrow(
      `${op} has been removed.`
    )
    expect(actor.line).toBe('Ready')
    expect(view.board.nodes).toEqual([actor])
    expect(settings).toEqual({ team: 'automatic', atMost: 5, keep: 15 })
    expect(update).not.toHaveBeenCalled()
    expect(team).not.toHaveBeenCalled()
  }
)
