// A text too long for the hook comes back from Codex without its words. It counts as sent only by
// the words in the chat's own file, and never by another text that stands there.
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { diskRests } from './disk-rest'
import { program } from './program'
import { signal } from './program-events'
import type { Event } from './provider'
import type { Chat } from './shared'

const session = '0f0f0f0f-0000-4000-8000-000000000002'
let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'codex-long-'))
  vi.stubEnv('CODEX_HOME', home)
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CODEX_HOME', home)
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

// So many lines, as in the notes of a reload, go in as one piece.
const long = (word: string) =>
  Array.from({ length: 900 }, (_, i) => `Note ${i} of the ${word}.`).join('\n')
const asked = (text: string) =>
  `${JSON.stringify({
    timestamp: new Date().toISOString(),
    type: 'response_item',
    payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] }
  })}\n`

/** `written`: what the chat's file holds of it, `late` ms after the hook. */
async function send(written: string, late = 0) {
  const text = long('roof')
  const dir = join(home, 'sessions', '2026')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `rollout-2026-12-29T20-00-00-${session}.jsonl`)
  writeFileSync(path, asked(long('garden')))
  await vi.advanceTimersByTimeAsync(60_000)
  const child = Object.assign(new EventEmitter(), {
    pid: 0,
    exitCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough()
  })
  fake.child = child
  let box = ''
  let entered = 0
  child.stdin.on('data', (d: Buffer) => {
    for (const line of d.toString().split('\n').filter(Boolean)) {
      const { data } = JSON.parse(line) as { data?: string }
      if (data === '\r') {
        entered++
        box = ''
      } else if (data) {
        box = `[Pasted Content ${text.length} chars]`
      }
    }
  })
  const node = { id: 'a', name: 'Roof', agent: 'codex', depth: 1, messages: [] } as unknown as Chat
  const events: Event[] = []
  program('/tmp', node, text, (e) => events.push(e))
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds * 4; i++) {
      child.stdout.write(
        `\x1b[?2004h\x1b[2J\x1b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n› ${box}\r\n\r\n  GPT-6-Sol default · ~/demo`
      )
      await diskRests(3)
      await vi.advanceTimersByTimeAsync(250)
      await diskRests(3)
    }
  }
  for (let i = 0; i < 20 && !entered; i++) {
    await pass(1)
  }
  expect(entered).toBe(1)
  if (!late) {
    appendFileSync(path, asked(written))
  }
  const hook = async (hook_event_name: string, more = {}) => {
    const place = { session_id: session, transcript_path: path }
    const event_id = hook_event_name
    signal(fake.token, JSON.stringify({ ...place, hook_event_name, event_id, ...more }))
    await diskRests(5)
  }
  // Codex opens its session with the first prompt.
  await hook('SessionStart')
  await hook('UserPromptSubmit', { prompt_omitted: true })
  if (late) {
    await pass(late / 1000)
    appendFileSync(path, asked(written))
  }
  // It looks for the words fifty times before it says that they are not there.
  await pass(20)
  child.emit('close', 0)
  return { states: events.flatMap((e) => e.screenState ?? []), entered }
}

it.each([0, 1000])(
  'a long text is sent when its words stand in the file %i ms later',
  async (ms) => {
    const { states, entered } = await send(long('roof'), ms)
    expect(states).not.toContain('unsent')
    expect(states.at(-1)).toBe('busy')
    expect(entered).toBe(1)
  }
)

it('another text in the file does not prove it', async () => {
  expect((await send(long('cellar'))).states).toContain('unsent')
})
