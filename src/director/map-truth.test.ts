import { beforeAll, expect, it, vi } from 'vitest'
import type { View } from './shared'
import type { Event } from './frame'
import type * as Workers from './workers'
import type * as Native from './native'
import type * as Stream from './stream'
import type * as Hooks from './session-hooks'
import type * as Channel from './hook-channel'
import type * as Capacity from './capacity'

vi.mock('./capacity', async (actual) => ({
  ...(await actual<typeof Capacity>()),
  checkStart: async () => ({ slot: 1 })
}))

// This test supplies child lifecycle hooks, without looking for real Codex transcripts.
vi.mock('./sub-identity', () => ({ subIdentity: async () => undefined }))

let makeChat: typeof Workers.makeChat
let nativeEvents: typeof Native.nativeEvents
let reflect: typeof Stream.reflect
let sessionHooks: typeof Hooks.sessionHooks
let dispatchHook: typeof Channel.dispatchHook
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-map-truth/data'
  process.env.DIRECTOR_MAP_TERMINAL_HOME ??= '/tmp/director-map-truth/home'
  ;({ makeChat } = await import('./workers'))
  ;({ nativeEvents } = await import('./native'))
  ;({ reflect } = await import('./stream'))
  ;({ sessionHooks } = await import('./session-hooks'))
  ;({ dispatchHook } = await import('./hook-channel'))
})

it('chat arrival and child lifecycle facts replace stale map signs and placement', async () => {
  const root = makeChat('Director', 'codex', '')
  const manager = makeChat('App', 'codex', '', root)
  const session = '11111111-1111-4111-8111-111111111111'
  const child = '22222222-2222-4222-8222-222222222222'
  manager.conversation = session
  const view = { board: { nodes: [root, manager], areas: [] } } as unknown as View
  const receive = (e: Event) => {
    if (e.native) {
      nativeEvents(manager, view, e.native, () => {})
    }
    reflect(view, manager, e)
  }
  manager.state = 'Working'
  const off = sessionHooks(
    'map-truth',
    manager,
    '/tmp',
    () => undefined,
    () => session,
    receive
  )
  const hook = async (hook_event_name: string, extra: object = {}) => {
    await dispatchHook(
      'map-truth',
      JSON.stringify({
        session_id: session,
        hook_event_name,
        ...extra
      })
    )
  }
  try {
    await hook('PreToolUse', {
      tool_use_id: 'review',
      tool_name: 'spawn_agent',
      tool_input: { task: 'Review' }
    })
    await hook('SubagentStart', { agent_id: child })
    const helper = view.board.nodes.find((n) => n.observed === child)!
    expect([helper?.name, helper?.parent, helper?.state]).toEqual(['Review', manager.id, 'Working'])
    await hook('Stop', { session_id: child, agent_id: child })
    expect([helper.state, helper.retired]).toEqual(['Done', true])
    expect(manager.state).toBe('Working')
    manager.outgoing = { text: 'Check it', from: 'Director', failed: true }
    manager.state = 'Waiting'
    manager.line = 'Typed but not sent: open Terminal'
    receive({ user: 'Check it', screenState: 'unsent' })
    expect([manager.state, manager.line, manager.messages.at(-1)?.from]).toEqual([
      'Working',
      'Working',
      'Director'
    ])
    receive({
      native: {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'tool',
              name: 'Agent',
              input: { description: 'Check links' }
            }
          ]
        }
      }
    })
    await hook('PreToolUse', {
      tool_use_id: 'tool',
      tool_name: 'Agent',
      tool_input: { description: 'Check links' }
    })
    await hook('SubagentStart', { agent_id: '33333333-3333-4333-8333-333333333333' })
    expect(view.board.nodes.filter((n) => n.name === 'Check links')).toHaveLength(1)
    await hook('SubagentStop', { agent_id: '33333333-3333-4333-8333-333333333333' })
    receive({
      native: { method: 'process/started', params: { processId: 'job', command: 'npm test' } }
    } as unknown as Event)
    const job = view.board.nodes.find((n) => n.observed === 'job')!
    expect([job.parent, job.helper, job.model, job.state]).toEqual([
      manager.id,
      'Process',
      '',
      'Working'
    ])
    receive({
      native: { method: 'process/exited', params: { processId: 'job' } }
    } as unknown as Event)
    expect([job.state, job.retired]).toEqual(['Done', true])
    // A step may arrive before the start hook that identifies its parent.
    const task = (id: string, parent: string, subtype: string) =>
      receive({
        native: {
          type: 'system',
          subtype,
          task_id: id,
          parent_task_id: parent,
          status: 'running',
          description: id
        }
      })
    task('nested', '', 'task_progress')
    task('parent', '', 'task_started')
    task('nested', 'parent', 'task_started')
    const parent = view.board.nodes.find((n) => n.observed === 'parent')!
    const nested = view.board.nodes.find((n) => n.observed === 'nested')!
    expect([nested.parent, nested.depth]).toEqual([parent.id, parent.depth + 1])
  } finally {
    off?.()
  }
})
