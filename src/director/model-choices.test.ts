import { expect, it } from 'vitest'
import { saveMovesUp, startModel } from './model-choices'
import { sessionArgs } from './session-hooks'
import { modelRows } from './Picker'
import type { Chat, View } from './shared'

const node = (model: string, more = {}) =>
  ({ id: model, agent: 'claude', model, messages: [], ...more }) as unknown as Chat

it('opens saved agents on the newest Opus and Sonnet, and keeps a choice the person fixed', () => {
  const nodes = [
    node('claude-opus-5-5', { reported: { model: 'claude-opus-5-5' } }),
    node('claude-sonnet-5-5'),
    node('claude-opus-4-7', { exact: true, reported: { model: 'claude-opus-4-7' } }),
    node('gpt-6-sol', { agent: 'codex' }),
    node('claude-opus-5-5', { archived: true })
  ]
  const view = {
    board: { nodes },
    preference: { agent: 'claude', model: 'claude-opus-5-5' },
    settings: {
      director: {},
      manager: { agent: 'claude', model: 'claude-opus-4-7', exact: true },
      helper: { agent: 'claude', model: 'claude-sonnet-5-5' }
    }
  } as unknown as View
  saveMovesUp(view)
  expect(nodes.map((n) => n.model)).toEqual([
    'claude-opus-5-6',
    'claude-sonnet-5-6',
    'claude-opus-4-7',
    'gpt-6-sol',
    'claude-opus-5-5'
  ])
  expect(nodes[0].reported?.model).toBe('claude-opus-5-6')
  expect(view.preference?.model).toBe('claude-opus-5-6')
  expect([view.settings?.manager.model, view.settings?.helper.model]).toEqual([
    'claude-opus-4-7',
    'claude-sonnet-5-6'
  ])
  const model = (n: Chat) => {
    const args = sessionArgs(n, '/', undefined, false)
    return args[args.indexOf('--model') + 1]
  }
  expect(nodes.slice(0, 3).map(model)).toEqual(['opus', 'sonnet', 'claude-opus-4-7'])
})
it('shows the newest listed models first in the picker, whatever their number', () => {
  const list = ['claude-opus-5-6', 'claude-opus-7', 'claude-sonnet-5-6', 'claude-haiku-5-5']
  const rows = modelRows(
    'claude',
    list.map((id) => ({ id, label: id })),
    'claude:'
  )
  expect(rows.filter((r) => !r.older).map((r) => r.id)).toEqual([
    'claude:claude-opus-7',
    'claude:claude-sonnet-5-6',
    'claude:claude-haiku-5-5'
  ])
})

it('uses the newest learned Sonnet for an inherited Haiku manager', async () => {
  const { learnModels } = await import('../shared/agent-map/newest-model')
  learnModels(['claude-sonnet-7-1'])
  expect(
    startModel({ action: 'manager', agent: 'claude' }, false, node('claude-haiku-5-5'))
  ).toEqual({
    model: 'claude-sonnet-7-1',
    moved: {
      moved:
        'Haiku 5.5 was inherited for a manager, so this runs Sonnet 7.1. Name --model to choose a different one.'
    }
  })
})
