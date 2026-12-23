import { beforeEach, expect, it, vi } from 'vitest'
import type { Computer } from '../shared/agent-map/resources'
import type { Chat } from './shared'
import type { Hook } from './program-events'
import type { Preferences } from './preferences'

const gib = 1024 ** 3
const reading = vi.hoisted(() => ({ value: undefined as unknown }))
vi.mock('../main/memory/map-computer', () => ({ computer: async () => reading.value }))
vi.mock('./footprint', () => ({ footprint: () => undefined }))
const sample = (free = 3 * gib, age = 0): Computer => ({
  at: Date.now() - age,
  memory: { total: 10 * gib, free },
  agents: [],
  limits: []
})
const hook = (tool: string, id: string, extra: Partial<Hook> = {}): Hook => ({
  session_id: 'parent',
  hook_event_name: 'PreToolUse',
  tool_name: tool,
  tool_use_id: id,
  ...extra
})
beforeEach(() => {
  vi.resetModules()
  reading.value = sample()
})

it('native and helper starts share one budget, including nested and concurrent calls', async () => {
  const { subagentRoom } = await import('./subagent-room')
  const { checkStart, releaseSlot } = await import('./capacity')
  const { rooms } = await import('./room-state')
  const gate = subagentRoom({ agent: 'claude' } as Chat, '/tmp', () => undefined)
  const tools = ['Agent', 'Task', 'spawn_agent', 'spawnAgent', 'collaboration.spawn_agent']
  const results = await Promise.all(
    tools.map((tool, i) => gate.hook(hook(tool, `${i}`, { agent_id: i ? 'nested' : undefined })))
  )
  // Nothing is answered for a start with room: the program asks, or not, as it always does.
  // The fifth has no room and is not stopped either: it only counts for nothing.
  expect(results.filter((x) => x === undefined)).toHaveLength(5)
  expect(rooms.flying()).toBe(4)
  await expect(checkStart(false, false, { agent: 'claude' })).rejects.toThrow()
  const admitted = 0
  await gate.hook(hook('Task', String(admitted), { hook_event_name: 'PostToolUseFailure' }))
  const helper = await checkStart(false, false, { agent: 'claude' })
  expect(helper?.slot).toBeDefined()
  releaseSlot(helper?.slot)
  await gate.hook(hook('', '', { hook_event_name: 'SubagentStart', agent_id: 'child' }))
  await gate.hook(hook('', '', { hook_event_name: 'SubagentStop', agent_id: 'child' }))
  expect(rooms.flying()).toBe(2)
  gate.close()
  expect(rooms.flying()).toBe(0)
})

it.each(['low', 'stale', 'missing', 'failed'])(
  'leaves the program alone on a %s reading',
  async (kind) => {
    reading.value =
      kind === 'low'
        ? sample(0.1 * gib)
        : kind === 'stale'
          ? sample(9 * gib, 60000)
          : kind === 'missing'
            ? { ...sample(), memory: undefined }
            : null
    const { subagentRoom } = await import('./subagent-room')
    const gate = subagentRoom({ agent: 'codex' } as Chat, '/tmp', () => undefined)
    expect(await gate.hook(hook('spawn_agent', 'call'))).toBeUndefined()
    gate.close()
  }
)

it('enforces the same team limit for Codex native starts', async () => {
  reading.value = sample(9 * gib)
  const { subagentRoom } = await import('./subagent-room')
  const limited = subagentRoom(
    { agent: 'codex' } as Chat,
    '/tmp',
    () => ({ team: 'automatic', atMost: 1 }) as Preferences
  )
  expect(await limited.hook(hook('spawn_agent', 'a'))).toBeUndefined()
  expect(await limited.hook(hook('spawn_agent', 'b'))).toBeUndefined()
  limited.close()
})

it('refuses no sub-agent: not one told twice, without a call of its own, or after the end', async () => {
  const { subagentRoom } = await import('./subagent-room')
  const { rooms } = await import('./room-state')
  const gate = subagentRoom({ agent: 'claude' } as Chat, '/tmp', () => undefined)
  const twice = [gate.hook(hook('Task', 'a')), gate.hook(hook('Task', 'a'))]
  expect(await Promise.all(twice)).toEqual([undefined, undefined])
  expect(await gate.hook(hook('Task', '', { tool_use_id: undefined }))).toBeUndefined()
  // Counted once, however often it was told.
  expect(rooms.flying()).toBe(1)
  gate.close()
  expect(await gate.hook(hook('Task', 'b'))).toBeUndefined()
  expect(rooms.flying()).toBe(0)
})
