// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { MOST_DRAWN, forgetDrawn, keepDrawn, letGoOfMarks } from './chat-parts'

it('lets go of marked parts with the marks, and of opened ones when there are too many', () => {
  const kept = new Map<HTMLElement, 'marked' | 'opened' | ''>()
  const add = (use: 'marked' | 'opened' | '') => {
    const part = document.createElement('div')
    kept.set(part, use)
    keepDrawn(part, (all) => {
      const now = kept.get(part)
      if (now === 'marked' || (now === 'opened' && !all)) {
        return false
      }
      return kept.delete(part)
    })
  }
  const all = MOST_DRAWN * 4
  for (let i = 0; i < all; i++) {
    add('marked')
  }
  // Words that are marked never disappear, however many they are.
  expect(kept.size).toBe(all)
  kept.forEach((_, part) => kept.set(part, ''))
  letGoOfMarks()
  expect(kept.size).toBe(MOST_DRAWN)
  for (let i = 0; i < all; i++) {
    add('opened')
  }
  expect(kept.size).toBe(MOST_DRAWN * 2)
  // The newest ones stayed.
  expect([...kept.values()].every((use) => use === 'opened')).toBe(true)
  kept.forEach((_, part) => forgetDrawn(part))
})
