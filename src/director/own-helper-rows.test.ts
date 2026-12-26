// Helpers a program starts with its own tool: the row of whoever started them shows their work.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mapBoard } from './board'
import { checklist } from './checklist'
import { flags } from './commands'
import { itemOwner } from './item-state'
import { subagents } from './observed'
import type { Frame } from './frame'
import type { Hook } from './program-events'
import type { Board, Chat, View } from './shared'
import type * as Native from './native'
import type * as Setup from './setup'

vi.mock('electron', () => ({ app: { getVersion: () => '0' }, safeStorage: {} }))

let nativeEvents: typeof Native.nativeEvents
let rest: typeof Setup.rest
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ nativeEvents } = await import('./native'))
  ;({ rest } = await import('./setup'))
})

let view: View
let boss: Chat
const chat = (id: string, parent: string | null, more: Partial<Chat> = {}) =>
  ({
    id,
    name: id,
    parent,
    depth: parent ? 1 : 0,
    agent: 'claude',
    model: '',
    state: 'Working',
    messages: [],
    line: '',
    start: 0,
    ...more
  }) as Chat
const run = (...args: string[]) => checklist(view.board, boss, flags(args))
const seen = () => mapBoard(view.board, Date.now())
const marks = () => Object.fromEntries(seen().areas[0].checks.map((c) => [c.text, c.mark]))
const row = (text: string) => view.board.areas[0].checks.find((c) => c.text === text)!
const named = (name: string) => view.board.nodes.find((n) => n.name === name)!
const send = (frame: object | undefined) =>
  nativeEvents(boss, view, frame as Frame, () => undefined)
const hook = (h: Partial<Hook>) =>
  ({ session_id: 's', hook_event_name: 'PreToolUse', ...h }) as Hook

const four = ['Walls', 'Roof', 'Doors', 'Paint']
/** Each program's own way to say that a helper started and that it ended. */
const programs = {
  claude: () => {
    const s = subagents()
    return {
      start: (name: string, by?: string) => {
        s.note(hook({ agent_id: by, tool_name: 'Agent', tool_input: { description: name } }))
        send(s.start(hook({ hook_event_name: 'SubagentStart', agent_id: `id-${name}` })))
      },
      end: (name: string) =>
        send(s.stop(hook({ hook_event_name: 'SubagentStop', agent_id: `id-${name}` })))
    }
  },
  codex: () => {
    const told = (name: string, tool: string, status: string, by = 'root') =>
      send({
        method: tool === 'closeAgent' ? 'item/completed' : 'item/started',
        params: {
          item: {
            type: 'collabAgentToolCall',
            tool,
            taskName: name,
            senderThreadId: by,
            receiverThreadIds: [`id-${name}`],
            agentsStates: { [`id-${name}`]: { status } }
          }
        }
      })
    return {
      start: (name: string, by?: string) => told(name, 'spawnAgent', 'running', by),
      end: (name: string) => told(name, 'closeAgent', 'completed')
    }
  }
}
const command = (id: string) =>
  send({
    type: 'system',
    subtype: 'task_started',
    task_id: id,
    task_type: 'process',
    status: 'running',
    description: id
  })

beforeEach(() => {
  boss = chat('m', 'd', { kept: true })
  const board = {
    nodes: [chat('d', null, { state: 'Idle' }), boss],
    areas: [
      {
        id: 'a',
        name: 'House',
        manager: 'm',
        checks: ['Build', 'Garden', 'Street'].map((text) => ({
          id: text,
          text,
          state: 'open',
          revision: 0
        }))
      }
    ]
  } as unknown as Board
  view = { board } as View
})

describe.each(['claude', 'codex'] as const)('own helpers of %s', (program) => {
  beforeEach(() => {
    boss.agent = program
  })

  it('keep their row at work while the manager is on the next one, until the last ends', () => {
    const own = programs[program]()
    run('--doing', 'Build')
    const revision = row('Build').revision
    four.forEach((name) => own.start(name))
    expect(row('Build').given).toHaveLength(4)
    // The app says nothing of its own about the row.
    expect(row('Build')).toMatchObject({ revision, assignee: 'm', state: 'doing' })
    run('--doing', 'Garden')
    expect(marks()).toEqual({ Build: 'doing', Garden: 'doing', Street: 'open' })
    const picture = seen()
    expect(picture.nodes.find((n) => n.id === 'm')?.item).toBe('Garden')
    expect(picture.nodes.find((n) => n.name === 'Roof')?.item).toBe('Build')
    expect(picture.areas[0].checks[0].by).toBe(named('Paint').id)
    four.slice(1).forEach((name) => own.end(name))
    expect(marks().Build).toBe('doing')
    own.end('Walls')
    expect(marks()).toEqual({ Build: 'started', Garden: 'doing', Street: 'open' })
  })

  it('work on while their manager rests, and only on their own row', () => {
    const own = programs[program]()
    run('--doing', 'Build')
    own.start('Walls')
    run('--doing', 'Garden')
    boss.state = 'Idle'
    expect(marks()).toEqual({ Build: 'doing', Garden: 'started', Street: 'open' })
  })

  it('never hold the row: that stays with a helper of the app or the manager', () => {
    const own = programs[program]()
    const real = chat('w', 'm', { depth: 2 })
    view.board.nodes.push(real)
    run('--doing', 'Build')
    own.start('Walls')
    run('--link', 'Build', '--agent', 'w')
    expect(row('Build').assignee).toBe('w')
    run('--unlink', 'Build', '--agent', 'w')
    expect(row('Build').assignee).toBe('m')
    expect(row('Build').given).toEqual([named('Walls').id])
    // Its holder closed: the row goes back to the manager, not to the program's own helper.
    row('Build').assignee = 'w'
    real.archived = true
    expect(itemOwner(view.board, view.board.areas[0], row('Build'))?.id).toBe('m')
    expect(marks().Build).toBe('doing')
  })

  it('are gone after a restart of the app; new ones get the saved row', () => {
    const own = programs[program]()
    run('--doing', 'Build')
    four.forEach((name) => own.start(name))
    run('--doing', 'Garden')
    view = { ...view, board: JSON.parse(JSON.stringify(view.board)) }
    boss = view.board.nodes.find((n) => n.id === 'm')!
    expect(marks()).toMatchObject({ Build: 'doing', Garden: 'doing' })
    rest(view)
    expect(marks()).toEqual({ Build: 'started', Garden: 'started', Street: 'open' })
    boss.state = 'Working'
    expect(marks()).toEqual({ Build: 'started', Garden: 'doing', Street: 'open' })
    programs[program]().start('Trees')
    expect(named('Trees').workingItem).toBe('Garden')
  })

  it('a helper of a helper is on the row of the one that started it', () => {
    const own = programs[program]()
    run('--doing', 'Build')
    own.start('Walls')
    run('--doing', 'Garden')
    own.start('Bricks', 'id-Walls')
    expect(named('Bricks')).toMatchObject({ parent: named('Walls').id, workingItem: 'Build' })
  })
})

it('the manager links one elsewhere, and later signs of it do not bring it back', () => {
  const own = programs.claude()
  run('--doing', 'Build')
  own.start('Walls')
  run('--link', 'Street', '--agent', 'Walls')
  own.start('Walls')
  run('--doing', 'Garden')
  expect(marks()).toEqual({ Build: 'started', Garden: 'doing', Street: 'doing' })
})

it('a note of the manager on the row of its own helpers brings the manager back to it', () => {
  const own = programs.claude()
  run('--doing', 'Build')
  own.start('Walls')
  run('--doing', 'Garden')
  run('--doing', 'Build', '--progress', 'Half way')
  own.start('Roof')
  expect([boss.workingItem, named('Roof').workingItem]).toEqual(['Build', 'Build'])
})

it('a plain command is no agent: no row, no link', () => {
  run('--doing', 'Build')
  command('watch')
  expect(row('Build').given).toBeUndefined()
  expect(() => run('--link', 'Garden', '--agent', 'watch')).toThrow('No agent has that name.')
  run('--doing', 'Garden')
  expect(marks()).toEqual({ Build: 'started', Garden: 'doing', Street: 'open' })
})

it('a command with the same name does not stand in the way of the helper', () => {
  const own = programs.claude()
  command('Walls')
  own.start('Walls')
  run('--link', 'Street', '--agent', 'Walls')
  expect(marks().Street).toBe('doing')
})

it('a finished row, or none, takes no helper', () => {
  const own = programs.claude()
  own.start('Walls')
  run('--doing', 'Build')
  run('--ready', 'Build', '--proof', 'Seen')
  own.start('Roof')
  expect(row('Build')).toMatchObject({ ready: true })
  expect(row('Build').given).toBeUndefined()
  expect([named('Walls').workingItem, named('Roof').workingItem]).toEqual([undefined, undefined])
})

it('a helper comes back to work when its starter talks to it again', () => {
  vi.useFakeTimers()
  const own = programs.claude()
  run('--doing', 'Build')
  own.start('Walls')
  const id = named('Walls').id
  own.end('Walls')
  vi.advanceTimersByTime(300)
  own.start('Walls')
  vi.advanceTimersByTime(1000)
  expect(named('Walls')).toMatchObject({ id, state: 'Working', archived: false, retired: false })
  own.end('Walls')
  vi.advanceTimersByTime(1000)
  expect(named('Walls')).toMatchObject({ state: 'Done', archived: true })
  own.start('Walls')
  expect(named('Walls')).toMatchObject({ id, state: 'Working', archived: false })
  expect(marks().Build).toBe('doing')
  vi.useRealTimers()
})
