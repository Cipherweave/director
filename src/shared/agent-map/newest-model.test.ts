import { describe, expect, it } from 'vitest'
import { shortModel } from './layers'
import { isOlder, launchModel, learnModels, movedUp, moveUp, newestListed } from './newest-model'

const claude = (model: string, exact?: boolean) => ({ agent: 'claude', model, exact })
describe('older Opus and Sonnet move to the newest of the same kind', () => {
  it('starts them by family name, so the program picks its newest, and leaves every other model alone', () => {
    expect(launchModel(claude('claude-opus-5-5'))).toBe('opus')
    expect(launchModel(claude('claude-sonnet-4-5-20250929'))).toBe('sonnet')
    expect(launchModel(claude('claude-opus-4-7[1m]'))).toBe('opus[1m]')
    expect(launchModel(claude('claude-opus-4-7', true))).toBe('claude-opus-4-7')
    for (const id of ['', 'sonnet', 'claude-haiku-4-5', 'claude-fable-5-1', 'my-gateway-opus']) {
      expect(launchModel(claude(id))).toBe(id)
    }
    expect(launchModel({ agent: 'codex', model: 'gpt-6-sol' })).toBe('gpt-6-sol')
  })
  it('moves a saved choice up, but never one the person fixed or a Codex one', () => {
    const saved = [
      claude('claude-sonnet-5-5'),
      claude('claude-opus-4-7', true),
      claude('claude-haiku-4-5')
    ]
    saved.forEach(moveUp)
    expect(saved.map((s) => s.model)).toEqual([
      'claude-sonnet-5-6',
      'claude-opus-4-7',
      'claude-haiku-4-5'
    ])
  })
  it('follows a release the program reports, and an older program does not turn it back', () => {
    learnModels(['claude-opus-6', 'claude-sonnet-5-10-20270101', 'default', 'gpt-9'])
    learnModels(['claude-opus-5-6', 'claude-sonnet-5-6'])
    expect(movedUp('claude-opus-5-6')).toBe('claude-opus-6')
    expect(movedUp('claude-sonnet-5-9[1m]')).toBe('claude-sonnet-5-10[1m]')
    expect(isOlder('claude-opus-6')).toBe(false)
    expect(shortModel('sonnet')).toBe('Sonnet 5.10')
  })
  it('puts the newest listed one of each family first', () => {
    expect(
      newestListed([
        'claude-sonnet-5-5',
        'opus',
        'claude-opus-5-5',
        'claude-opus-5-6',
        'claude-sonnet-5-6'
      ])
    ).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6'])
  })
})
