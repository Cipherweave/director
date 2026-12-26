import { beforeAll, describe, expect, it } from 'vitest'
import { subagents } from './observed'
import type { Hook } from './program-events'
import type { Chat, View } from './shared'
import type { Frame } from './frame'
import type * as Native from './native'
import type * as Workers from './workers'

const hook = (h: Partial<Hook>) =>
  ({ session_id: 's', hook_event_name: 'PreToolUse', ...h }) as Hook
let nativeEvents: typeof Native.nativeEvents
let makeChat: typeof Workers.makeChat
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ nativeEvents } = await import('./native'))
  ;({ makeChat } = await import('./workers'))
})
function board(model = 'claude-opus-5-5') {
  const director = makeChat('Director', 'claude', model)
  const view = { board: { nodes: [director], areas: [] } } as unknown as View
  const send = (f: object | undefined, node: Chat = director) =>
    nativeEvents(node, view, f as Frame, () => undefined)
  return { director, view, send, nodes: view.board.nodes }
}

describe('map placement', () => {
  it('places sub agents under the Director, their helpers under them, and links the checklist section', () => {
    const { director, view, send, nodes } = board()
    view.board.areas.push({ id: 'a', name: 'web site', manager: undefined, checks: [] })
    const s = subagents()
    s.note(hook({ tool_name: 'Agent', tool_input: { description: 'Web site' } }))
    send(s.start(hook({ agent_id: 'm', agent_type: 'general-purpose' })))
    s.note(hook({ agent_id: 'm', tool_name: 'Agent', tool_input: { description: 'Fix footer' } }))
    send(s.start(hook({ agent_id: 'w', agent_type: 'general-purpose' })))
    const [, m, w] = nodes
    expect([m.name, m.parent, m.depth]).toEqual(['Web site', director.id, 1])
    expect([w.name, w.parent, w.depth]).toEqual(['Fix footer', m.id, 2])
    expect(view.board.areas).toHaveLength(1)
    expect(view.board.areas[0].manager).toBe(m.id)
    expect(JSON.stringify(nodes.map((n) => [n.name, n.line]))).not.toMatch(/general-purpose/)
    // A step inside the worker is what its row says it is doing now.
    send(s.step(hook({ agent_id: 'w', tool_name: 'Grep', tool_input: { pattern: 'footer' } })))
    expect(w.line).toBe('Search for footer')
  })
  it('keeps the nested Codex task and replaces a missing description with the first observed step', () => {
    const { send, nodes } = board()
    const agents = subagents()
    send(agents.start(hook({ agent_id: 'parent' })))
    send(
      agents.step(
        hook({
          agent_id: 'parent',
          tool_name: 'Read',
          tool_input: { file_path: '/demo/orders.csv' }
        })
      )
    )
    agents.note(
      hook({ agent_id: 'parent', tool_name: 'spawn_agent', tool_input: { task: '配達_日程' } })
    )
    send(agents.start(hook({ agent_id: 'child' })))
    send(
      agents.step(
        hook({ agent_id: 'child', tool_name: 'Read', tool_input: { file_path: '/demo/days.csv' } })
      )
    )
    expect(nodes[1].name).toBe('Read orders.csv')
    expect([nodes[2].name, nodes[2].parent, nodes[2].line]).toEqual([
      '配達 日程',
      nodes[1].id,
      'Read days.csv'
    ])
  })
  it('ends a sub agent the moment it hands its report in, also when its stop is never told', () => {
    const { send, nodes } = board()
    const s = subagents()
    s.note(hook({ tool_name: 'Agent', tool_input: { description: 'Check the links' } }))
    send(s.start(hook({ agent_id: 'h', agent_type: 'general-purpose' })))
    expect(nodes[1].state).toBe('Working')
    send(s.step(hook({ agent_id: 'h', tool_name: 'SubagentHandback', tool_input: {} })))
    expect([nodes.length, nodes[1].state, nodes[1].retired]).toEqual([2, 'Done', true])
  })
  it('never takes the hand in for a new helper, in the program’s own messages either', () => {
    const { send, nodes } = board()
    const use = (id: string, name: string, inside?: string) =>
      send({
        type: 'assistant',
        parent_tool_use_id: inside,
        message: { content: [{ type: 'tool_use', id, name, input: { description: 'Read it' } }] }
      })
    use('t1', 'Agent')
    use('t2', 'SubagentHandback', 't1')
    expect(nodes.slice(1).map((n) => [n.name, n.state])).toEqual([['Read it', 'Done']])
  })
  it('gives a sub agent its real model: the one named, a family name resolved, else its parent’s', () => {
    const { send, nodes } = board('claude-opus-5-5')
    const s = subagents()
    for (const [id, model] of [
      ['a', ''],
      ['b', 'sonnet'],
      ['c', 'claude-haiku-5-5'],
      ['d', 'inherit']
    ]) {
      s.note(hook({ tool_name: 'Agent', tool_input: { description: `Job ${id}`, model } }))
      send(s.start(hook({ agent_id: id, agent_type: 'general-purpose' })))
    }
    expect(nodes.slice(1).map((n) => n.model)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-6',
      'claude-haiku-5-5',
      'claude-opus-5-5'
    ])
  })
  it('uses the model the program reported for a session started without one', () => {
    const { director, send, nodes } = board('')
    director.reported = { model: 'claude-fable-5-2' }
    const s = subagents()
    s.note(hook({ tool_name: 'Agent', tool_input: { description: 'Check' } }))
    send(s.start(hook({ agent_id: 'x', agent_type: 'general-purpose' })))
    expect(nodes[1].model).toBe('claude-fable-5-2')
  })
  it('shows another program’s worker with its own logo and model, and no model when none was named', () => {
    const { send, nodes } = board()
    const frame = (id: string, model: string) => ({
      type: 'system',
      subtype: 'task_started',
      task_id: id,
      task_type: 'worker',
      agent: 'codex',
      status: 'running',
      description: 'GPT worker',
      summary: 'Do it.',
      model
    })
    send(frame('bg-1', 'gpt-6.2-sol'))
    send(frame('bg-2', ''))
    send({
      type: 'system',
      subtype: 'task_started',
      task_id: 'bg-3',
      task_type: 'process',
      status: 'running',
      description: 'Background task · npm',
      summary: 'npm run dev'
    })
    expect(nodes.slice(1).map((n) => [n.agent, n.model, n.helper, n.state])).toEqual([
      ['codex', 'gpt-6.2-sol', 'Worker', 'Working'],
      ['codex', '', 'Worker', 'Working'],
      ['claude', '', 'Process', 'Working']
    ])
    send({ type: 'system', subtype: 'task_notification', task_id: 'bg-1', status: 'completed' })
    expect(nodes[1].state).toBe('Done')
    expect(nodes[1].retired).toBe(true)
  })
  it('puts the program’s own to-do list under the section the agent already manages', () => {
    const { director, view, send } = board()
    const manager = makeChat('Director app', 'claude', '', director)
    view.board.nodes.push(manager)
    view.board.areas.push({
      id: 'sec',
      name: 'director APP',
      manager: manager.id,
      checks: [{ id: 'hand', text: 'Added by hand', state: 'open', revision: 0 }]
    })
    const todo = (todos: object[]) => ({
      type: 'assistant',
      message: { content: [{ type: 'tool_use', name: 'TodoWrite', input: { todos } }] }
    })
    send(todo([{ content: 'Read the diff', status: 'in_progress' }]), manager)
    send(
      todo([
        { content: 'Read the diff', status: 'completed' },
        { content: 'Write tests', status: 'pending' }
      ]),
      manager
    )
    expect(view.board.areas).toHaveLength(1)
    expect(view.board.areas[0].checks.map((c) => [c.text, c.state])).toEqual([
      ['Added by hand', 'open'],
      ['Read the diff', 'done'],
      ['Write tests', 'open']
    ])
  })
})
