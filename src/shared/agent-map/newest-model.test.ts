import { expect, it } from 'vitest'
import { newestListed } from './newest-model'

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
