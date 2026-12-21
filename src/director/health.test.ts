import { expect, it } from 'vitest'
import { properties } from './stream'
import { tool } from './program-events'
import { teamNote } from './team-note'
import type { Board, Chat } from './shared'
import { checklist } from './checklist'
import { flags } from './commands'
import { notesOf } from './readback'

it('counts only matched failures and actual reopen transitions, without exposing inputs or repeating unchanged facts', () => {
  const d = {
    id: 'd',
    name: 'Director',
    parent: null,
    state: 'Idle',
    messages: []
  } as unknown as Chat
  const m = { ...d, id: 'm', agent: 'claude', name: 'Review', parent: 'd', kept: true } as Chat
  const board: Board = {
    run: 'r',
    nodes: [d, m],
    areas: [
      {
        id: 'a',
        name: 'Review',
        manager: 'm',
        checks: [{ id: '1', text: 'Review', state: 'done', revision: 0 }]
      }
    ]
  }
  const event = (id: string, name: string) =>
    tool({
      session_id: 's',
      hook_event_name: name,
      tool_name: 'Bash',
      tool_use_id: id,
      tool_input: { command: 'private' }
    })
  const fail = (id: string) => properties(m, event(id, 'PostToolUseFailure'))
  fail('missing')
  properties(m, event('1', 'PreToolUse'))
  fail('1')
  fail('1')
  const initial = teamNote(board, d, 1)
  expect(initial?.text).not.toMatch(/context|failed|compaction/)
  initial?.read()
  properties(m, event('2', 'PreToolUse'))
  fail('2')
  properties(m, { native: { type: 'system', subtype: 'compact_boundary' } })
  properties(m, { context: 76 })
  for (let i = 0; i < 2; i++) {
    checklist(board, d, flags(['--id', '1', '--set', 'open']))
  }
  const next = teamNote(board, d, 2)
  expect(next?.text).toContain(
    'context 76%, 1 compaction, same command failed 2 times, work reopened 1 time'
  )
  expect(next?.text).not.toContain('private')
  next?.read()
  expect(teamNote(board, d, 3)).toBeUndefined()
})
it('requires an explicit saved state and bounded lists from the old program', () => {
  const facts = { saved: true, owed: [], decisions: [], rules: [] }
  for (const change of [
    { saved: false },
    { owed: undefined },
    { rules: [''] },
    { decisions: ['x'.repeat(601)] },
    { tools: true }
  ]) {
    expect(notesOf(JSON.stringify({ ...facts, ...change }))).toBeUndefined()
  }
})
