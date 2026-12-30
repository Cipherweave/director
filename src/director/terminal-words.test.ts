// Words typed in Terminal and messages from Chat go into Claude side by side: each is known by its
// words and stands in Chat once. The whole way from the box to Chat; only the program is a stand-in.
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { diskRests } from './disk-rest'
import { sessions } from './sessions'
import { signal } from './program-events'
import { terminalCommand } from './program-io'
import { rewrite } from './queue'
import type { Chat, View } from './shared'

const rule = '─'.repeat(60)
const session = '0f0f0f0f-0000-4000-8000-000000000001'
beforeEach(() => {
  const home = mkdtempSync(join(process.env.DIRECTOR_MAP_ROOT ?? tmpdir(), 'words-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', home)
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', home)
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

async function open() {
  const dir = join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'roof')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${session}.jsonl`)
  writeFileSync(path, '')
  const child = Object.assign(new EventEmitter(), {
    pid: 0,
    exitCode: null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough()
  })
  fake.child = child
  const keys: string[] = []
  child.stdin.on('data', (d: Buffer) => {
    for (const line of d.toString().split('\n').filter(Boolean)) {
      const { data } = JSON.parse(line)
      void (data && keys.push(data))
    }
  })
  const node = {
    id: 'a',
    name: 'Roof',
    parent: null,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: 0,
    messages: [],
    interactive: true,
    conversation: session
  } as unknown as Chat
  const view = {
    board: { nodes: [node], areas: [], run: 'r' },
    folder: '/tmp',
    available: ['claude'],
    roles: { director: '', manager: '' },
    settings: { force: true },
    quotas: {}
  } as unknown as View
  const host = sessions(view, () => undefined)
  host.launch(node, '', true)
  for (let i = 0; i < 100 && !host.clients.has('a'); i++) {
    await vi.advanceTimersByTimeAsync(20)
    await diskRests(5)
  }
  let [step, clock] = [0, 0]
  const hook = async (hook_event_name: string, more: object = {}) => {
    signal(
      fake.token,
      JSON.stringify({
        session_id: session,
        transcript_path: path,
        hook_event_name,
        event_id: `e${step++}`,
        ...more
      })
    )
    await diskRests(5)
  }
  /** The box shows this for so long. */
  async function show(box: string, seconds: number, work = true) {
    for (let i = 0; i < seconds * 4; i++) {
      const busy = work ? `✻ Thinking… (${clock++}s · esc to interrupt)` : ''
      child.stdout.write(`\x1b[2J\x1b[H● Hi\r\n${busy}\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\n  auto`)
      await diskRests(3)
      await vi.advanceTimersByTimeAsync(250)
      await diskRests(3)
    }
  }
  const row = (r: object) => appendFileSync(path, `${JSON.stringify(r)}\n`)
  const queue = (operation: string, content?: string) =>
    row({ type: 'queue-operation', operation, content })
  const press = (text: string) =>
    terminalCommand({ action: 'input', id: node.screen, text } as never, {} as never, node)
  /** The person types it in Terminal and presses Enter. */
  async function enter(words: string) {
    for (const key of words) {
      await press(key)
    }
    await show(words, 0.25)
    await press('\r')
  }
  await hook('SessionStart')
  await show('', 4, false)
  await hook('UserPromptSubmit', { prompt: 'Start' })
  await show('', 6)
  keys.length = 0
  return {
    node,
    host,
    child,
    hook,
    show,
    row,
    queue,
    press,
    enter,
    say: (text: string, ...more: unknown[]) => host.say(node, text, ...(more as [])),
    typed: (words: string) => keys.filter((k) => k.includes(words)).length,
    // eslint-disable-next-line no-control-regex -- Why: the marks of a paste are these.
    last: () => keys.at(-1)!.replace(/\x1b\[20[01]~|\r/g, ''),
    /** What stands in Chat since then, and who said it. */
    chat: () => node.messages.filter((m) => m.text !== 'Start').map((m) => `${m.from}: ${m.text}`)
  }
}
const ran = (name: string) => ({
  type: 'user',
  message: { content: `<command-name>${name}</command-name>` }
})

describe('words of the Terminal, decided while a message is on its way', () => {
  it.each(['Fix the roof', 'Check the footer'])(
    '“%s” is no proof of it: it waits for the menu and goes in',
    async (words) => {
      const me = await open()
      await me.enter(words)
      await me.show('', 0.25)
      await me.hook('UserPromptSubmit', { prompt: words })
      await me.show('', 0.5)
      await me.enter('/model')
      me.say('Check the footer')
      await me.show('', 0.5)
      await me.hook('PreToolUse', { tool_name: 'Read', tool_input: {}, tool_use_id: 'u1' })
      await me.show('', 2)
      expect(me.chat().slice(0, 1)).toEqual([`You: ${words}`])
      expect([me.typed('footer'), me.node.queued?.length]).toEqual([0, 1])
      me.row(ran('/model'))
      await me.show('', 2)
      await me.hook('UserPromptSubmit', { prompt: 'Check the footer' })
      await me.show('', 1)
      expect(me.typed('footer')).toBe(1)
      expect(me.chat().filter((t) => t.startsWith('You'))).toEqual([
        `You: ${words}`,
        'You: Check the footer'
      ])
      expect([me.node.outgoing, me.node.queued ?? []]).toEqual([undefined, []])
      me.host.close(me.node)
    }
  )
  it('each stands in Chat once, with who said it', async () => {
    const me = await open()
    await me.enter('Fix the roof')
    await me.show('', 0.25)
    await me.hook('UserPromptSubmit', { prompt: 'Fix the roof' })
    await me.show('', 0.5)
    me.say('Paint it', 'Maya', [], { head: 'From the Director you report to', sender: 'x' })
    await me.show('', 0.25)
    await me.hook('UserPromptSubmit', { prompt: me.last() })
    await me.show('', 4)
    expect(me.chat()).toEqual(['You: Fix the roof', 'Maya: Paint it'])
    me.host.close(me.node)
  })
  it('a very long one without its words is not taken for a short one', async () => {
    const me = await open()
    me.say('Check the footer')
    await me.show('', 0.25)
    await me.hook('UserPromptSubmit', { prompt_omitted: true })
    await me.show('', 0.25)
    expect([me.node.outgoing?.text, me.chat().length]).toEqual(['Check the footer', 1])
    await me.hook('UserPromptSubmit', { prompt: 'Check the footer' })
    expect(me.node.outgoing).toBeUndefined()
    expect(me.chat().at(-1)).toBe('You: Check the footer')
    me.host.close(me.node)
  })
  it('a hook with other words does not stop the search for ours', async () => {
    const me = await open()
    me.say('Check the footer')
    await me.show('', 0.25)
    await me.hook('UserPromptSubmit', { prompt: 'Fix the roof' })
    await me.show('', 12)
    expect(me.node.outgoing).toBeUndefined()
    expect(me.chat().filter((t) => !t.includes('may not'))).toEqual([
      'You: Fix the roof',
      'You: Check the footer'
    ])
    expect(me.chat().at(-1)).toContain('This message may not have arrived.')
    me.say('third')
    await me.show('', 0.25)
    expect(me.typed('third')).toBe(1)
    me.host.close(me.node)
  })
  const wrapped = (t: string) =>
    `\n\n<pasted_content id="0a1b">\n${t}\n</pasted_content id="0a1b">\n`
  const long = 'A line of some length that fills the page. '.repeat(25)
  it.each([
    [
      'a sign nobody sees',
      'Check\u200b the foo\u00adter',
      (t: string) => t.replace(/\p{Cf}/gu, '')
    ],
    ['a long text', long, wrapped],
    [
      'a long text that quotes a pasted one',
      `See:\n<pasted_content id="0363">\nold\n</pasted_content id="0363">\n${long}`,
      wrapped
    ]
  ])('%s is known as Claude gives it back', async (_, words, back) => {
    const me = await open()
    me.say(words)
    await me.show('', 0.25)
    await me.hook('UserPromptSubmit', { prompt: back(me.last()) })
    await me.show('', 12)
    expect(me.node.outgoing).toBeUndefined()
    expect(me.chat()).toHaveLength(1)
    me.say('second')
    await me.show('', 0.5)
    expect(me.typed('second')).toBe(1)
    me.host.close(me.node)
  })
  it('a first task with a sign that is a key in a terminal does not stay on its way', async () => {
    const me = await open()
    me.host.close(me.node)
    const words = 'Paint \x1b[31mit'
    me.node.outgoing = { text: words, words, from: 'You', at: Date.now() }
    me.host.launch(me.node, words, true)
    for (let i = 0; i < 100 && !me.host.clients.has('a'); i++) {
      await vi.advanceTimersByTimeAsync(20)
      await diskRests(5)
    }
    await me.hook('SessionStart')
    await me.show('', 6, false)
    await me.hook('UserPromptSubmit', { prompt: me.last() })
    await me.show('', 4)
    expect(me.node.outgoing).toBeUndefined()
    me.host.close(me.node)
  })
  it('a message is known with the marks of its pictures and the paths of its files', async () => {
    const me = await open()
    const key = `${session}/${session}.txt`
    me.say('Look', 'You', [{ name: 'a.txt', type: 'text/plain', key }])
    await me.show('', 0.25)
    expect(me.last()).toMatch(/^Look\nAttached file /)
    await me.hook('UserPromptSubmit', { prompt: me.last() })
    expect([me.node.outgoing, me.chat()]).toEqual([undefined, ['You: Look']])
    me.host.close(me.node)
  })
})

describe('while Claude compacts, its own queue proves a message', () => {
  const compacting = async (words: string) => {
    const me = await open()
    me.say(words)
    await me.show('', 0.25)
    me.queue('enqueue', words)
    await me.show('', 2)
    expect([me.node.outgoing, me.chat()]).toEqual([undefined, [`You: ${words}`]])
    return me
  }
  it('its late hook does not show it again', async () => {
    const me = await compacting('Check the footer')
    await me.hook('UserPromptSubmit', { prompt: 'Check the footer' })
    await me.show('', 3)
    expect(me.chat()).toEqual(['You: Check the footer'])
    // The same words typed there later are new ones.
    await me.hook('UserPromptSubmit', { prompt: 'Check the footer' })
    await me.hook('PreToolUse', { tool_name: 'Read', tool_input: {}, tool_use_id: 'u1' })
    expect(me.chat().filter((t) => t.startsWith('You'))).toHaveLength(2)
    me.host.close(me.node)
  })
  it.each([
    ['Check the footer', 'Check the footer'],
    ['ok', 'Look at the footer']
  ])('“%s” given back, then “%s” sent: it goes in, and so does the next', async (first, then) => {
    const me = await compacting(first)
    await me.press('\x1b')
    me.queue('popAll', first)
    await me.show(first, 4, false)
    await me.press('\x15')
    await me.show('', 8, false)
    me.say(then)
    await me.show('', 0.25, false)
    await me.hook('UserPromptSubmit', { prompt: then })
    await me.show('', 3)
    expect(me.node.outgoing).toBeUndefined()
    await me.hook('Stop', { last_assistant_message: 'done' })
    me.say('third')
    await me.show('', 2, false)
    expect(me.typed('third')).toBe(1)
    me.host.close(me.node)
  })
  it('a row without words proves nothing as long as ours stand in the box', async () => {
    const me = await open()
    me.say('Check the footer')
    await me.show('Check the footer', 0.25)
    me.queue('enqueue')
    await me.show('Check the footer', 2)
    expect(me.node.outgoing?.text).toBe('Check the footer')
    await me.show('', 2)
    expect(me.node.outgoing).toBeUndefined()
    expect(me.chat()).toEqual(['You: Check the footer'])
    me.host.close(me.node)
  })
})

it('two commands that wait for the end of the turn: nothing is typed before both have run', async () => {
  const me = await open()
  const menu = async () => {
    me.child.stdout.write('\x1b[2J\x1b[HMemory\r\n❯ 1. User\r\n  2. Project')
    for (let i = 0; i < 8; i++) {
      await diskRests(3)
      await vi.advanceTimersByTimeAsync(250)
    }
  }
  for (const command of ['/memory', '/agents']) {
    await me.enter(command)
    await me.show('', 0.5)
    me.queue('enqueue', command)
    await me.show('', 0.5)
  }
  me.say('Go on')
  await me.show('', 3)
  await me.hook('Stop', { last_assistant_message: 'done' })
  me.queue('dequeue')
  await menu()
  // Claude takes the second one before it writes the row of the first.
  me.queue('dequeue')
  await me.show('', 2, false)
  me.row(ran('/memory'))
  await me.show('', 2, false)
  await menu()
  expect(me.typed('Go on')).toBe(0)
  me.row(ran('/agents'))
  await me.show('', 2, false)
  expect(me.typed('Go on')).toBe(1)
  me.host.close(me.node)
})

describe('a helper that had not taken its task', () => {
  const words = 'Paint it\n\nWhen it is finished: director orchestration worker-done'
  it('gets it again only as the person sends it, with all that was typed', async () => {
    const me = await open()
    me.node.outgoing = { text: 'Paint it', words, from: 'Maya', at: Date.now() }
    me.host.close(me.node)
    me.host.launch(me.node, '', true)
    for (let i = 0; i < 100 && !me.host.clients.has('a'); i++) {
      await vi.advanceTimersByTimeAsync(20)
      await diskRests(5)
    }
    await me.hook('SessionStart')
    await me.show('', 6, false)
    expect(me.typed('Paint it')).toBe(0)
    const [q] = me.node.queued!
    expect(q).toMatchObject({ text: 'Paint it', stays: 'unsure' })
    expect(rewrite(me.node, q.at, q.text)).toBe(true)
    me.host.deliver(me.node)
    await me.show('', 2)
    expect(me.last()).toBe(words)
    expect(me.node.outgoing).toMatchObject({ text: 'Paint it', words })
    me.host.close(me.node)
  })
  it('also after something stood over the box', async () => {
    const me = await open()
    await me.press('/model')
    await me.press('\r')
    me.node.queued = [{ text: 'Paint it', words, from: 'Maya', at: Date.now() }] as never
    me.host.deliver(me.node)
    await me.show('', 3)
    expect(me.typed('Paint it')).toBe(0)
    me.row(ran('/model'))
    await me.show('', 2)
    expect(me.last()).toBe(words)
    me.host.close(me.node)
  })
})
