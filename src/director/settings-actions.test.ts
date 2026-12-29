import { expect, it, vi } from 'vitest'
import { initial } from './preferences'
import { editSettings } from './settings-actions'
import type { View } from './shared'

vi.mock('./signals', () => ({ configureSignals: vi.fn() }))

it('keeps legacy settings while saving a chosen model as written', async () => {
  const saved = {
    ...initial,
    previousDisplaySetting: 'as saved',
    director: { agent: 'claude' as const, model: 'claude-opus-4-7', exact: true },
    manager: { agent: 'claude' as const, model: 'claude-sonnet-4-5' }
  }
  const view: View = {
    settings: saved,
    board: { run: 'demo', nodes: [], areas: [] },
    folder: '/demo',
    available: ['claude'],
    roles: { director: '', manager: '' },
    theme: 'system'
  }
  const entry = { view }
  const next = {
    ...saved,
    director: { agent: 'claude' as const, model: 'claude-opus-5-5' }
  }
  await editSettings({ action: 'settings', settings: next }, entry, [entry], saved, {} as never)

  expect(entry.view.settings).toMatchObject({
    previousDisplaySetting: 'as saved',
    director: { model: 'claude-opus-5-5', exact: true },
    manager: { model: 'claude-sonnet-4-5' }
  })
  expect(entry.view.settings?.manager.exact).toBeUndefined()
})
