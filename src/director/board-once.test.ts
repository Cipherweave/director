import { expect, it, vi } from 'vitest'
import type { MapCheck } from '../shared/agent-map/types'
import type { Board, Chat } from './shared'

const built = vi.hoisted(() => ({ n: 0 }))
vi.mock('./job-marks', async (real) => {
  const marks = await real<typeof import('./job-marks')>()
  return {
    ...marks,
    job: <T>(name: string, run: () => T) => {
      if (name === 'index') built.n++
      return marks.job(name, run)
    }
  }
})

import { mapBoard } from './board'
import { checklistContext } from './checklist-context'
import { checklist } from './checklist'
import { flags } from './commands'
import { finishHook, finishStatus, wakeManagers } from './manager-finish'
import { watchRows } from './row-facts'
import { teamList } from './team'
import { withWaits } from './waits-for'

// The size of a real board on 30 December 2026, when one hook held the app up for 1.2 seconds: it
// built the index of all agents again for each row.
const AGENTS = 1853
const ROWS = 204

function big() {
  const node = (i: number, more: Partial<Chat> = {}) =>
    ({
      id: `n${i}`,
      name: `Agent ${i}`,
      parent: i ? 'n1' : null,
      depth: i ? 2 : 0,
      agent: 'claude',
      model: '',
      line: '',
      state: 'Idle',
      start: 0,
      messages: [],
      archived: i > 40,
      helper: false,
      ...more
    }) as Chat
  const nodes = Array.from({ length: AGENTS }, (_, i) => node(i))
  nodes[1] = node(1, { parent: 'n0', depth: 1, kept: true, state: 'Working' })
  const checks = Array.from({ length: ROWS }, (_, i) => ({
    id: `row-${i}`,
    text: `Row number ${i}`,
    state: i % 20 ? 'done' : 'open',
    started: i % 40 ? undefined : 1,
    given: [`n${2 + (i % 30)}`],
    created: 1,
    revision: 0
  })) as MapCheck[]
  const areas = [{ id: 'area', name: 'Agent 1', manager: 'n1', checks }]
  return { board: { run: 'demo', nodes, areas } as Board, manager: nodes[1], director: nodes[0] }
}

it.each([
  [
    'the checklist given with a message',
    (b: ReturnType<typeof big>) =>
      checklistContext(b.board, b.manager, JSON.stringify({ hook_event_name: 'UserPromptSubmit' }))
  ],
  [
    'the end of a turn',
    (b: ReturnType<typeof big>) => finishHook(b.board, b.manager, { hook_event_name: 'Stop' })
  ],
  ['the line of a manager', (b: ReturnType<typeof big>) => finishStatus(b.board, b.manager) ?? '-'],
  [
    'the regular look at every manager',
    (b: ReturnType<typeof big>) => {
      const looked = vi.fn(() => false)
      wakeManagers(b.board, looked, () => true, Date.now() + 60_000)
      return looked
    }
  ],
  ['the regular look at every row', (b: ReturnType<typeof big>) => String(watchRows(b.board))],
  [
    'the whole checklist',
    (b: ReturnType<typeof big>) => checklist(b.board, b.manager, flags(['--json']))
  ],
  [
    'a mark on a row',
    (b: ReturnType<typeof big>) =>
      checklist(b.board, b.manager, flags(['--doing', 'Row number 20', '--progress', 'On it']))
  ],
  ['what every agent waits for', (b: ReturnType<typeof big>) => withWaits(b.board, b.board.nodes)],
  ['the map', (b: ReturnType<typeof big>) => mapBoard(b.board, Date.now())],
  ['the team', (b: ReturnType<typeof big>) => teamList(b.board, b.director)]
])('builds the index of the board once for %s, not once for each row', (_, act) => {
  const b = big()
  act(b)
  built.n = 0
  const answer = act(b)
  expect(answer).toBeTruthy()
  expect(built.n).toBeLessThanOrEqual(3)
})
