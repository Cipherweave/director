import { expect, it, vi } from 'vitest'
vi.mock('./usage', () => ({ measure: async () => ({}) }))
vi.mock('./catalog', () => ({ models: () => [] }))
vi.mock('./attach', () => ({ attachChat: async () => undefined }))
import { executor } from './session-commands'
import type { View } from './shared'

function setup(depth: number) {
  const settings = { team: 'automatic', atMost: 5, keep: 15 }
  const view = { settings, board: { nodes: [{ id: 'a', depth }], areas: [] } } as unknown as View
  const run = executor(
    view,
    new Map([['a', { token: 't' }]]) as never,
    new Set(),
    () => false,
    () => ({}) as never,
    () => undefined,
    () => undefined
  )
  return { settings, say: (...a: string[]) => run(['orchestration', 'team-size', ...a], 't') }
}

it('an agent can lower the number, never raise it or change the mode', async () => {
  const { settings, say } = setup(1)
  await say('--at-most', '3', '--mode', 'off')
  expect(settings).toEqual({ team: 'automatic', atMost: 3, keep: 15 })
  await say('--at-most', '9', '--keep', '5')
  expect(settings).toEqual({ team: 'automatic', atMost: 3, keep: 15 })
})

it('a helper cannot change it at all', async () => {
  const { settings, say } = setup(2)
  await expect(say('--at-most', '1')).rejects.toThrow('Only the Director and managers')
  expect(settings.atMost).toBe(5)
})
