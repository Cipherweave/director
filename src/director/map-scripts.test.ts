// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Scripts } from '../../design/agent-map/Scripts'
import { boardScripts, mapBoard } from './board'
import { shownMark } from '../shared/agent-map/layers'
import type { Board, Chat } from './shared'

const chat = (id: string, parent: string | null, extra: Partial<Chat> = {}): Chat => ({
  id,
  name: id,
  parent,
  agent: 'claude',
  model: '',
  line: '',
  state: 'Idle',
  depth: parent ? 1 : 0,
  start: 1000,
  messages: [],
  ...extra
})

it('keeps the wait label and routes a closed subagent’s script to its nearest visible ancestor', () => {
  const command = { helper: 'Process', state: 'Working', command: 'pytest sample' } as const
  const nodes = [
    chat('Director', null),
    chat('Manager', 'Director'),
    chat('Run the sample tests', 'Manager', command),
    chat('Closed helper', 'Manager', { archived: true }),
    chat('Watch the example', 'Closed helper', command),
    chat('Idle agent', 'Director')
  ]
  const board = { nodes, areas: [] } as unknown as Board
  const [director, manager, script, orphan, idle] = mapBoard(board, 10000).nodes
  expect([director.id, shownMark(manager), manager.waits, shownMark(idle), idle.waits]).toEqual([
    'Director',
    'idle',
    'Waits for its test',
    'idle',
    undefined
  ])
  expect(boardScripts(board).get('Manager')).toEqual([nodes[2], nodes[4]])
  expect([script.parent, orphan.parent]).toEqual(['Manager', 'Closed helper'])
})

it('exposes a native keyboard-focusable script button, opens a named list and closes on Escape', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const select = vi.fn()
  try {
    await act(async () => {
      root.render(
        createElement(
          'div',
          { onClick: select },
          createElement(Scripts, {
            scripts: [chat('Watch the example', 'Director')],
            closeRowHint() {}
          })
        )
      )
    })
    const trigger = container.querySelector<HTMLButtonElement>('button')!
    expect(trigger.tabIndex).toBe(0)
    expect(trigger.getAttribute('aria-label')).toBe('1 script running')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    trigger.focus()
    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const list = document.querySelector('[role="dialog"][aria-label="1 script running"]')
    expect(list?.textContent).toContain('Watch the example')
    expect(list?.querySelector('time')?.dateTime).toBe('1970-01-01T00:00:01.000Z')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(select).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
