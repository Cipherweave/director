import { expect, it, vi } from 'vitest'
import { notify } from './tab-state'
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
