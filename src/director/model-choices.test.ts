import { expect, it } from 'vitest'
import { namedModel, startModel } from './model-choices'
import { options } from './program-options'
import { sessionArgs } from './session-hooks'
import { modelRows } from './Picker'
import type { Chat } from './shared'

it.each(['claude-opus-5-5', 'claude-sonnet-4-5-20250929', 'claude-opus-4-7[1m]', 'opus', ''])(
  'passes the chosen model to both Claude launch paths (%s)',
  (model) => {
    const node = { agent: 'claude', model } as Chat
    for (const args of [
      options(node, 'new-session', '/', 'saved-session'),
      sessionArgs(node, '/', 'saved-session', false)
    ]) {
      const flag = args.indexOf('--model')
      expect(flag >= 0 ? args[flag + 1] : '').toBe(model)
    }
  }
)

it('uses a named model, then the matching setting, then the provider default', () => {
  const preset = { agent: 'claude' as const, model: 'claude-haiku-4-5', exact: true }
  const arg = (model: string) => (flag: string) => (flag === 'model' ? model : '')
  expect(namedModel(arg('claude-opus-4-7'), 'claude', preset).model).toBe('claude-opus-4-7')
  expect(namedModel(arg(''), 'claude', preset)).toEqual({ model: preset.model, exact: true })
  expect(namedModel(arg(''), 'codex', preset).model).toBe('')
  expect(startModel({ agent: 'claude', model: '' }, preset).model).toBe('')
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
