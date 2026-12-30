// The whole way inside the app from a program's own signals to "it takes a message now": a chat
// that is done while eight sub agents go on. Only the program itself is a stand-in.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return { child: undefined as unknown, token: '' }
})
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  launchProgram: (...args: unknown[]) => {
    fake.token = args[4] as string
    return fake.child
  },
  closeTerminal: () => undefined
}))
vi.mock('./signals', async (original) => ({
  ...(await original<object>()),
  recorder: () => vi.fn(),
  critical: vi.fn()
}))
import { program } from './program'
import { critical } from './signals'
import { signal } from './program-events'
import { terminalCommand } from './program-io'
import type { Event } from './provider'
import type { Chat } from './shared'

const rule = '─'.repeat(60)
const box = `${rule}\r\n❯ \r\n${rule}\r\n`
const names = ['Roof', 'Door', 'Wall', 'Floor', 'Path', 'Pond', 'Fence', 'Gate']
/** What Claude Code 2.1 shows when its turn is over and sub agents still run: their clocks tick. */
const waiting = (tick: number) =>
  `● All plans are ready.\r\n\r\n✻ Waiting for 8 background agents to finish\r\n\r\n${box}  ⏵⏵ auto mode on · 8 background tasks\r\n\r\n  ● main\r\n${names
    .map((n, i) => `  ◯ general-purpose  ${n} plan   ${tick + i}s · ↓ 12.3k tokens`)
    .join('\r\n')}`

beforeEach(() =>
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
)
afterEach(() => vi.useRealTimers())

async function open() {
  const child = Object.assign(new EventEmitter(), {
    pid: 0,
    exitCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough()
  })
  fake.child = child
  const states: string[] = []
  const events: Event[] = []
  const session = '0f0f0f0f-0000-4000-8000-000000000001'
  const node = { id: 'a', parent: 'd', agent: 'claude', messages: [], state: 'Working' }
  const chat = program(
    '/demo',
    node as unknown as Chat,
    '',
    (e: Event) => {
      events.push(e)
      if (e.screenState) states.push(e.screenState)
    },
    session
  )
  let step = 0
  const hook = async (hook_event_name: string, extra: object = {}) => {
    signal(
      fake.token,
      JSON.stringify({ session_id: session, hook_event_name, event_id: `e${step++}`, ...extra })
    )
    await new Promise((done) => setImmediate(done))
  }
  /** The screen of `seconds` seconds, drawn anew each second. */
  async function show(screen: (tick: number) => string, seconds: number) {
    for (let i = 0; i < seconds; i++) {
      child.stdout.write(`\u001b[2J\u001b[H${screen(i)}`)
      await new Promise((done) => setImmediate(done))
      await vi.advanceTimersByTimeAsync(1000)
    }
  }
  await hook('SessionStart')
  await show(() => box, 3)
  await hook('UserPromptSubmit', { prompt: 'Plan the garden house' })
  await show((t) => `✻ Thinking… (${t}s · esc to interrupt)\r\n${box}`, 2)
  const written: string[] = []
  child.stdin.on('data', (part: Buffer) => written.push(part.toString()))
  /** A key the person presses in the terminal. */
  const press = (text: string) =>
    terminalCommand(
      { action: 'input', id: chat.screen, text } as never,
      { isDestroyed: () => true } as never,
      { screen: chat.screen } as never
    )
  return { chat, child, events, hook, show, states, press, written }
}

it('is ready for a message as soon as its turn is over, and stays so while eight sub agents work', async () => {
  const { chat, hook, show, states } = await open()
  expect(states.at(-1)).toBe('busy')
  await hook('Stop')
  await show(waiting, 3)
  expect(states.at(-1)).toBe('ready')
  const from = states.length
  for (let i = 0; i < 24; i++) {
    const agent_id = `child-${i % 8}`
    await hook('PreToolUse', { agent_id, tool_name: 'Read' })
    await show(waiting, 1)
    await hook(i % 5 ? 'PostToolUse' : 'PostToolUseFailure', { agent_id, tool_name: 'Read' })
  }
  expect(states.slice(from).filter((s) => s !== 'ready')).toEqual([])
  await hook('SubagentStop', { agent_id: 'child-1' })
  expect(states.at(-1)).toBe('ready')
  // A sub agent's end wakes the chat by itself: its own next step is work again.
  await hook('PreToolUse', { tool_name: 'Read' })
  expect(states.at(-1)).toBe('busy')
  await hook('Stop')
  await show(waiting, 3)
  expect(states.at(-1)).toBe('ready')
  chat.stop()
})

it('asks for the person while a sub agent has a question, and is ready again once it is answered', async () => {
  const { chat, hook, show, states } = await open()
  await hook('Stop')
  await show(waiting, 3)
  await hook('PermissionRequest', { agent_id: 'child-2', tool_name: 'Bash' })
  expect(states.at(-1)).toBe('waiting')
  await show(() => 'Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n\r\nEsc to cancel', 3)
  // Another one works on meanwhile: the question is still open.
  await hook('PostToolUse', { agent_id: 'child-3', tool_name: 'Read' })
  expect(states.at(-1)).toBe('waiting')
  await show(waiting, 1)
  await hook('PostToolUse', { agent_id: 'child-2', tool_name: 'Bash' })
  await show(waiting, 3)
  expect(states.at(-1)).toBe('ready')
  chat.stop()
})

const menu = 'Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n\r\nEsc to cancel'

it('is ready again after the person answered with a key, however long the chat had rested', async () => {
  const { chat, hook, show, states, press } = await open()
  await hook('Stop')
  await show(waiting, 3)
  await hook('Notification', { notification_type: 'idle_prompt' })
  await show(waiting, 3)
  await hook('PermissionRequest', { agent_id: 'child-2', tool_name: 'Bash' })
  await show(() => menu, 3)
  press('1')
  await show(waiting, 1)
  await hook('PostToolUse', { agent_id: 'child-2', tool_name: 'Bash' })
  await show(waiting, 40)
  expect(states.at(-1)).toBe('ready')
  chat.stop()
})

it('types nothing into a question it does not know the words of', async () => {
  for (const question of [
    'Run this?\r\n\r\n  1. Once',
    'Which colour?\r\n\r\n❯ 1. Red\r\n  2. Blue'
  ]) {
    const { chat, hook, show, states, written } = await open()
    await hook('Stop')
    await show(waiting, 3)
    await hook('PermissionRequest', { agent_id: 'child-1', tool_name: 'Bash' })
    await show(() => question, 3)
    await hook('PostToolUse', { agent_id: 'child-3', tool_name: 'Read' })
    await show(() => question, 5)
    expect(states.at(-1)).toBe('waiting')
    expect(() => chat.ask('Use the blue pot')).toThrow()
    expect(written.join('')).not.toContain('blue pot')
    chat.stop()
  }
})

it('shows work when the chat was woken while the question was open', async () => {
  const { chat, hook, show, states } = await open()
  await hook('Stop')
  await show(waiting, 3)
  await hook('PermissionRequest', { agent_id: 'child-1', tool_name: 'Bash' })
  await show(() => menu, 3)
  await hook('PreToolUse', { tool_name: 'Read' })
  // On a low terminal the words "esc to interrupt" may be cut off.
  for (const words of [' · esc to interrupt', '']) {
    const work = (t: number) => `✻ Thinking… (${t}s${words})\r\n${box}`
    await hook('PermissionRequest', { agent_id: 'child-1', tool_name: 'Bash' })
    await show(() => menu, 3)
    await show(work, 1)
    await hook('PostToolUse', { agent_id: 'child-1', tool_name: 'Bash' })
    await show(work, 5)
    expect(states.at(-1)).toBe('busy')
    await hook('Stop')
    await show(waiting, 3)
    expect(states.at(-1)).toBe('ready')
  }
  chat.stop()
})

it('takes several messages at work, one after the other, and its state never changes', async () => {
  const { chat, hook, show, states, written } = await open()
  const from = states.length
  const typed = () => written.filter((w) => w.includes('200~')).length
  chat.ask('Paint the door')
  // The next one has to wait only until Claude says it took this one.
  expect(() => chat.ask('And the wall')).toThrow()
  await hook('UserPromptSubmit', { prompt: 'Paint the door' })
  chat.ask('And the wall')
  await hook('UserPromptSubmit', { prompt: 'And the wall' })
  expect(typed()).toBe(2)
  await show((t) => `✻ Thinking… (${t}s · esc to interrupt)\r\n${box}`, 5)
  expect(states.slice(from).filter((s) => s !== 'busy')).toEqual([])
  await hook('Stop')
  await show(waiting, 3)
  expect(states.at(-1)).toBe('ready')
  chat.stop()
})

it('ignores a replayed prompt hook without logging a delivery fault', async () => {
  vi.mocked(critical).mockClear()
  const { chat, hook, events } = await open()
  const prompt = { prompt: 'Draw the roof', event_id: 'same-event' }
  await hook('UserPromptSubmit', prompt)
  const seen = events.length
  await hook('UserPromptSubmit', prompt)
  expect(events).toHaveLength(seen)
  expect(critical).not.toHaveBeenCalled()
  chat.stop()
})

it('does not report a closed chat when Director stops its terminal', async () => {
  vi.mocked(critical).mockClear()
  const { chat, child, events } = await open()
  chat.stop()
  child.emit('close')
  expect(events.some((e) => e.failure)).toBe(false)
  expect(critical).not.toHaveBeenCalled()
})

it('does not report an unsent message when the person presses Escape', async () => {
  vi.mocked(critical).mockClear()
  const { chat, events, press, show, written } = await open()
  chat.ask('Paint the door')
  await new Promise((done) => setImmediate(done))
  expect(written.some((part) => part.includes('200~'))).toBe(true)
  press('\x1b')
  expect(events.some((e) => e.interrupted)).toBe(true)
  await show(() => box, 15)
  expect(critical).not.toHaveBeenCalled()
  chat.stop()
})
