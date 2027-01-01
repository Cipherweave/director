import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StartWaiting } from './StartWaiting'
import type { Chat, View } from './shared'
import { expect, it, vi } from 'vitest'
import { readKeeperList } from '../main/memory/keeper-reader'
import * as keeper from '../shared/agent-map/keeper'

vi.mock('./client', () => ({ command: vi.fn(), report: vi.fn() }))

it('reads waiting, running and unchecked owner reports', () => {
  for (const state of ['waiting', 'running']) {
    const tell = { state, since: 123, checked: false }
    expect(keeper.readKeeperTell(JSON.stringify({ keeper: tell }))).toEqual(tell)
  }
  expect(keeper.readKeeperTell('{"keeper":{"state":"bad"}}')).toBeUndefined()
})

it('keeps the room on each side, including zero, and omits an unknown side', () => {
  const list = readKeeperList(
    JSON.stringify({ at: 1, free: {}, total: {}, rows: [], room: { windows: 0, ubuntu: 3 } })
  )
  expect(list?.room).toEqual({ windows: 0, ubuntu: 3 })
  expect(list?.room?.unix).toBeUndefined()
})

it('shows Start anyway only on the selected local pane for a manual start', () => {
  const keeper = { state: 'waiting', short: 'memory', since: 1, checked: false } as const
  const n = { id: 'owner', keeper, manualStart: true } as Chat
  const view = { board: { run: 'tab' }, selected: 'owner' } as View
  const pane = (node: Chat, data: View) =>
    renderToStaticMarkup(createElement(StartWaiting, { node, view: data }))
  expect(pane(n, view)).toContain('Start anyway')
  expect(pane({ ...n, manualStart: false }, view)).not.toContain('Start anyway')
  expect(pane(n, { ...view, selected: 'other' })).not.toContain('Start anyway')
  expect(pane({ ...n, keeper: { ...keeper, state: 'running' } }, view)).toBe('')
})
