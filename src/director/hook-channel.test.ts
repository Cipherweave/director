// The hooks only look. Claude runs them beside its work, so they may arrive in any order.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { register, SETTLES, signal, tellsStep } from './hook-channel'

const session = '12345678-1234-1234-1234-123456789012'
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())
function open() {
  const seen: string[] = []
  const off = register('t', async (f) => void seen.push(f.tool_use_id ?? f.hook_event_name))
  const say = (hook_event_name: string, at?: number[], more: object = {}) =>
    signal('t', JSON.stringify({ session_id: session, hook_event_name, at, ...more }))
  return { seen, off, say }
}

it('reads them in the order they began, whatever order they came in', async () => {
  const { seen, off, say } = open()
  say('PostToolUse', [30, 1], { tool_use_id: 'a' })
  say('Stop', [40, 1])
  say('UserPromptSubmit', [10, 1])
  await vi.advanceTimersByTimeAsync(SETTLES - 1)
  expect(seen).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(seen).toEqual(['UserPromptSubmit', 'a', 'Stop'])
  off()
})

it('leaves out a step that is over already, and one from before the end of the turn', async () => {
  const { seen, off, say } = open()
  say('PostToolUse', [30, 1], { tool_use_id: 'a' })
  say('Stop', [40, 1])
  await vi.advanceTimersByTimeAsync(SETTLES)
  // Very late: the map would show work where all is done.
  say('PreToolUse', [20, 1], { tool_use_id: 'a' })
  say('PreToolUse', [35, 1], { tool_use_id: 'b' })
  await vi.advanceTimersByTimeAsync(SETTLES)
  say('PreToolUse', [50, 1], { tool_use_id: 'c' })
  await vi.advanceTimersByTimeAsync(SETTLES)
  expect(seen).toEqual(['a', 'Stop', 'c'])
  off()
})

it('never gives anything back, not even for a chat it does not know or words it cannot read', () => {
  const { off, say } = open()
  expect(say('PreToolUse')).toBeUndefined()
  expect(signal('nobody', '{}')).toBeUndefined()
  expect(signal('t', 'not json')).toBeUndefined()
  off()
})

it('a broken event is left out, and those around it are read', async () => {
  const { seen, off, say } = open()
  say('PostToolUse', [10, 1], { tool_use_id: 'a' })
  for (const hook_event_name of [undefined, 5, {}, '']) {
    signal('t', JSON.stringify({ session_id: session, hook_event_name, at: [11, 1] }))
  }
  say('PostToolUse', [12, 1], { tool_use_id: { x: 1 } })
  say('PreToolUse', [13, 1], { agent_id: 7 })
  signal('t', 'null')
  say('Stop', [20, 1])
  await vi.advanceTimersByTimeAsync(SETTLES)
  expect(seen).toEqual(['a', 'Stop'])
  off()
})

it('takes a prompt of Claude once, though two hooks of a manager name it', () => {
  const claude = JSON.stringify({ session_id: session, hook_event_name: 'UserPromptSubmit' })
  const codex = JSON.stringify({ hook_event_name: 'UserPromptSubmit', turn_id: '1' })
  expect([undefined, 'display', 'rows', 'finish'].map((mode) => tellsStep(claude, mode))).toEqual([
    true,
    true,
    false,
    false
  ])
  // Codex has the one hook, which asks as well.
  expect(['rows', 'finish'].map((mode) => tellsStep(codex, mode))).toEqual([true, true])
  expect(tellsStep('{', 'rows')).toBe(false)
})
