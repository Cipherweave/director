import { expect, it, vi } from 'vitest'
import { notify, describe as describeTab } from './tab-state'
import type { Preferences } from './preferences'
import type { Entry } from './workspace'

vi.mock('electron', () => ({ Notification: { isSupported: () => false } }))

it('reports a question but does not declare the checklist finished when work stops', () => {
  const node = { state: 'Idle', messages: [], question: false }
  const entry = {
    view: { board: { nodes: [node], areas: [], run: 'one' } },
    host: { active: () => true, changing: () => false }
  } as unknown as Entry
  const settings = { done: true, waiting: true } as Preferences
  const states = new Map([['one', 'Working']])
  expect(notify([entry], settings, states)).toEqual([])
  node.question = true
  expect(notify([entry], settings, states)).toEqual(['An agent is waiting for you'])
})
it('takes only six words to make a tab title even for a long pasted message', () => {
  const text = 'one two three four five six seven '.repeat(1000).trim()
  const entry = {
    view: { board: { nodes: [{ messages: [{ from: 'You', text, typed: true }] }] } },
    host: { active: () => false, changing: () => false }
  } as unknown as Entry
  const split = String.prototype.split
  let words = 0
  const instrumented = vi.spyOn(String.prototype, 'split').mockImplementation(function (
    this: string,
    separator,
    limit
  ) {
    const result = Reflect.apply(split, this, [separator, limit])
    if (String(this) === text) words += result.length
    return result
  })
  let title: string | undefined
  try {
    title = describeTab(entry).title
  } finally {
    instrumented.mockRestore()
  }
  expect(title).toBe('one two three four five six')
  expect(words).toBeLessThanOrEqual(6)
})
