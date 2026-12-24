import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dir = vi.hoisted(() => {
  const { mkdtempSync: make } = require('node:fs')
  return make(`${require('node:os').tmpdir()}/director-inbox-`) as string
})
vi.mock('./runtime', async (original) => ({ ...(await original<object>()), root: dir }))
import { headOf, inbox, inTag, keep, type By, type Sent } from './inbox'
import { lengthOf, rowsFrom } from './unread'
import { handIn } from './hand-in'
import { enqueue } from './queue'
import { running as counts } from './task'
import type { Board, Chat } from './shared'

const session = '0f0f0f0f-0000-4000-8000-000000000001'
const by = { head: 'From the Director you report to' }
const row = {
  taken: (content: string) => ({ type: 'queue-operation', operation: 'enqueue', content }),
  back: (content: string) => ({ type: 'queue-operation', operation: 'popAll', content }),
  user: (content: unknown) => ({ type: 'user', message: { content }, origin: { kind: 'peer' } }),
  mid: (prompt: string) => ({ type: 'attachment', attachment: { type: 'queued_command', prompt } })
}

const real = setTimeout
let folder: string
let file: string
const open: { stop: () => void }[] = []
afterAll(() => rmSync(dir, { recursive: true, force: true }))
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'director-inbox-chat-'))
  file = join(folder, 'chat.jsonl')
  writeFileSync(file, '')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  open.splice(0).forEach((b) => b.stop())
  vi.useRealTimers()
  rmSync(folder, { recursive: true })
})
const write = (...rows: object[]) =>
  appendFileSync(
    file,
    rows.map((r) => `${JSON.stringify({ version: '2.1.357', ...r })}\n`).join('')
  )
/** File reading is real, so each step gives it real time beside the made-up clock. */
async function pass(ms: number) {
  for (let i = 0; i <= ms; i += 350) {
    await vi.advanceTimersByTimeAsync(350)
    await new Promise((done) => real(done, 25))
  }
}
/** Until it is so: how long the disk takes says nothing about the code. */
async function until(so: () => unknown) {
  for (let i = 0; i < 400 && !so(); i++) {
    await vi.advanceTimersByTimeAsync(50)
    await new Promise((done) => real(done, 10))
  }
}
const works = (node: Chat) =>
  counts({ board: { nodes: [node], areas: [] } as unknown as Board }, node)
const running: { node: Chat; out: { id: string }[] }[] = []
/** Every message kept for a program was handed to it. */
const went = () =>
  until(() =>
    running.every((p) => (p.node.sent ?? []).every((s) => p.out.some((o) => o.id === s.id)))
  )
function chat(more: Partial<Chat> = {}) {
  return {
    id: 'a',
    name: 'Roof',
    agent: 'claude',
    interactive: true,
    messages: [],
    transcript: { session, path: file },
    ...more
  } as unknown as Chat
}
function program(
  node: Chat,
  { first = false, there = true, place = async (p: { path: string }) => p.path } = {}
) {
  const out: { id: string; words: string }[] = []
  const unsure: { text: string; by: By }[] = []
  const given: object[] = []
  const screen = { bypass: false }
  const box = inbox(
    node,
    {
      place: async () => {
        const path = await place(node.transcript!)
        return { session: node.transcript!.session, path, bytes: await lengthOf(path) }
      },
      rows: async (p, wanted) => rowsFrom(await place(p), p.bytes, wanted),
      write: (frame) => {
        const { message, inbox: address } = frame as {
          message?: { id: string; text: string }
          inbox?: object
        }
        if (message) {
          out.push({ id: message.id, words: message.text.split('\n').slice(1, -1).join('\n') })
        } else if (address) {
          given.push(address)
        }
      },
      bypass: () => screen.bypass
    },
    first,
    (list) => void unsure.push(...(list ?? []))
  )
  open.push(box)
  running.splice(0, running.length, { node, out })
  const hook = (hook_event_name: string, extra: object = {}) =>
    box.hook({
      session_id: session,
      hook_event_name,
      ...(there ? { inbox: { socket: '/x', token: 'made-up' } } : {}),
      ...extra
    })
  const say = (text: string, from = 'Director') => {
    const s = keep(node, text, from, by)
    box.flush()
    return s
  }
  const ok = (s: Sent) => box.line(JSON.stringify({ posted: { id: s.id, ok: true } }))
  return { out, unsure, given, screen, box, hook, say, ok }
}

describe('a message for the inbox', () => {
  it('goes at once and in order, whatever the chat does, and nothing waits for the one before', async () => {
    const node = chat({ state: 'Waiting for you', question: true, ready: false })
    const p = program(node)
    p.hook('SessionStart')
    const all = Array.from({ length: 10 }, (_, i) => p.say(`same words ${i % 2}`))
    await went()
    expect(p.out.map((o) => o.id)).toEqual(all.map((s) => s.id))
    expect(new Set(p.out.map((o) => o.words)).size).toBe(10)
    expect(p.out[0].words).toBe(`${by.head} (message ${all[0].id}):\nsame words 0`)
  })

  it.each(['user', 'mid'] as const)('is over once a %s row shows it, not before', async (kind) => {
    const node = chat()
    const p = program(node)
    p.hook('SessionStart')
    const s = p.say('Paint it')
    await went()
    p.ok(s)
    write(row.taken(p.out[0].words), row.user([{ type: 'tool_result', content: p.out[0].words }]))
    await pass(20000)
    expect(node.sent).toEqual([s])
    expect(node.queued).toBeUndefined()
    write(row[kind](`Another Claude session sent a message:\n${p.out[0].words}`))
    await until(() => !node.sent)
    expect([node.sent, p.unsure, p.out.length]).toEqual([undefined, [], 1])
    expect(node.messages.map((m) => m.text)).toEqual(['Paint it', 'Message from Director read'])
  })

  it('is not sent again when the person took it back into the box', async () => {
    const node = chat()
    const p = program(node)
    p.hook('SessionStart')
    p.say('Paint it')
    await went()
    write(row.taken(p.out[0].words), row.back(p.out[0].words))
    await until(() => !node.sent)
    await pass(20000)
    expect([node.sent, node.queued, p.out.length]).toEqual([undefined, undefined, 1])
    expect(node.messages.at(-1)!.text).toBe('Message from Director taken back')
  })

  it('waits for the words the program was opened with, and for nothing else', async () => {
    const p = program(chat(), { first: true })
    p.hook('SessionStart')
    p.say('Second')
    await pass(1000)
    expect(p.out).toEqual([])
    p.hook('UserPromptSubmit', { prompt: 'First' })
    await went()
    expect(p.out).toHaveLength(1)
  })

  it('does not wait for opening words that never went in', async () => {
    const node = chat()
    const p = program(node, { first: true })
    p.hook('SessionStart')
    p.say('Second')
    node.outgoing = { text: 'First', from: 'You', failed: true } as Chat['outgoing']
    p.box.flush()
    await went()
    expect(p.out).toHaveLength(1)
  })

  it('goes once more to the next program, unless the transcript shows it as read', async () => {
    const node = chat()
    const one = program(node)
    one.hook('SessionStart')
    one.say('Read just before the end')
    const lost = one.say('Never read')
    await went()
    one.box.stop()
    write(row.taken(one.out[0].words), row.taken(one.out[1].words), row.user(one.out[0].words))
    node.sent = JSON.parse(JSON.stringify(node.sent))
    const two = program(node)
    two.hook('SessionStart')
    await until(() => two.out.length)
    expect(two.out.map((o) => o.id)).toEqual([lost.id])
  })

  it('is found in the earlier transcript when the chat began a new one', async () => {
    const node = chat()
    const p = program(node)
    p.hook('SessionStart')
    p.say('Paint it')
    await went()
    const next = join(folder, 'next.jsonl')
    writeFileSync(next, '')
    node.transcript = { session, path: next }
    write(row.user(p.out[0].words))
    await until(() => !node.sent)
    expect(node.sent).toBeUndefined()
  })
})

describe('one that never shows in the transcript', () => {
  const turn = (p: ReturnType<typeof program>) => {
    p.hook('UserPromptSubmit', { prompt: 'Something else' })
    p.hook('Stop', { last_assistant_message: 'Done.' })
  }
  const notSure = ['Paint it', 'Message from Director not confirmed']

  it.each(['turn', 'rest'])(
    'is said to both sides, never typed (after a %s)',
    async (kind) => {
      const node = chat({ state: kind === 'rest' ? 'Idle' : 'Working', ready: kind === 'rest' })
      const p = program(node)
      p.hook('SessionStart')
      p.ok(p.say('Paint it'))
      await went()
      expect(works(node)).toBe(true)
      if (kind === 'turn') {
        turn(p)
        turn(p)
      }
      await pass(20000)
      expect(p.unsure).toEqual([])
      await pass(15000)
      expect(p.unsure).toMatchObject([{ text: 'Paint it', by }])
      expect([node.sent, node.queued, p.out.length, works(node)]).toEqual([
        undefined,
        undefined,
        1,
        false
      ])
      expect(node.messages.map((m) => m.text)).toEqual(notSure)
      // Whatever the transcript shows later: it is over.
      write(row.user(p.out[0].words))
      await pass(5000)
      expect(p.out).toHaveLength(1)
    },
    30000
  )

  it('waits as long as the step it lies behind, and behind an open question', async () => {
    const node = chat({ state: 'Working' })
    const p = program(node)
    p.hook('SessionStart')
    p.say('Paint it')
    await went()
    await pass(60000)
    Object.assign(node, { state: 'Waiting for you', question: true })
    await pass(60000)
    // In Claude's own queue it stays there, over the ends of turns too.
    write(row.taken(p.out[0].words))
    await pass(4000)
    node.state = 'Working'
    turn(p)
    await pass(60000)
    expect([p.unsure, node.sent?.length]).toEqual([[], 1])
  }, 60000)
})

it('after the first one that never showed the next ones are typed, and the log says so once', async () => {
  const node = chat({ state: 'Idle', ready: true })
  const p = program(node)
  p.hook('SessionStart')
  p.ok(p.say('First'))
  await went()
  await pass(35000)
  expect([p.unsure.map((u) => u.text), p.box.takes()]).toEqual([['First'], false])
  p.say('Second')
  await until(() => node.queued)
  expect([p.out.length, node.queued?.map((q) => q.text)]).toEqual([1, ['Second']])
  // It shows after all: one that was typed may be on its way, so nothing changes back.
  write(row.user(p.out[0].words))
  await pass(5000)
  expect([p.box.takes(), node.queued?.length]).toEqual([false, 1])
  const log = readFileSync(join(dir, 'signals.log'), 'utf8')
  expect(log.split('never showed').length - 1).toBe(1)
}, 30000)

it('a chat opened with a command, which has no prompt, takes messages once it rests', async () => {
  const node = chat({ state: 'Working', outgoing: { text: '/model', from: 'You' } })
  const p = program(node, { first: true })
  p.hook('SessionStart')
  p.say('Paint it')
  await pass(1000)
  expect(p.out).toEqual([])
  Object.assign(node, { state: 'Idle', ready: true, outgoing: undefined })
  p.box.flush()
  await went()
  expect(p.out).toHaveLength(1)
})

it('what an earlier program was sent and cannot be read holds nothing, and is said', async () => {
  const lost = join(folder, 'held')
  const old = { id: 'aaaaaaaa', ...by, text: 'Old', from: 'Director', at: Date.now() - 9000 }
  const node = chat({ sent: [{ ...old, in: { session: 'b', path: lost, bytes: 0 } }] })
  const p = program(node, {
    place: async ({ path }) => {
      if (path === lost) {
        throw Object.assign(new Error('held'), { code: 'EACCES' })
      }
      return path
    }
  })
  p.hook('SessionStart')
  const s = p.say('New')
  await until(() => p.out.length)
  expect(p.out.map((o) => o.id)).toEqual([s.id])
  await pass(35000)
  expect([p.unsure.map((u) => u.text), p.out.length]).toEqual([['Old'], 1])
}, 30000)

it('bypass that shows while a message is on its way in is seen before it goes', async () => {
  let go = () => {}
  const node = chat()
  const p = program(node, {
    place: ({ path }) => new Promise((done) => (go = () => done(path)))
  })
  p.hook('SessionStart')
  p.say('Paint it')
  await pass(700)
  p.screen.bypass = true
  go()
  await until(() => node.queued)
  expect([p.out, node.queued?.length]).toEqual([[], 1])
})

it('a chat that was in bypass once gets its messages typed, whatever mode it changes to', async () => {
  const asks = { prompt: 'x', inbox: { socket: '', token: '' } }
  const node = chat()
  const p = program(node)
  p.hook('UserPromptSubmit', { prompt: 'x' })
  expect(p.box.takes()).toBe(true)
  p.hook('UserPromptSubmit', asks)
  p.hook('UserPromptSubmit', { prompt: 'x' })
  expect(p.box.takes()).toBe(false)
  p.say('One')
  await until(() => node.queued)
  expect([p.out, node.queued?.length]).toEqual([[], 1])
  // The next program of the same chat too.
  p.box.stop()
  const q = program(node)
  q.hook('UserPromptSubmit', { prompt: 'x' })
  expect(q.box.takes()).toBe(false)
})

it('a very long prompt is a message only by its id, never by its length', async () => {
  const node = chat()
  const p = program(node)
  p.hook('UserPromptSubmit', { prompt: 'x' })
  const s = p.say('long '.repeat(4000))
  await went()
  const omitted = { prompt: undefined, prompt_omitted: true }
  expect(p.hook('UserPromptSubmit', omitted)).toBe(false)
  expect(p.hook('UserPromptSubmit', { ...omitted, prompt_message: 'ffffffff' })).toBe(false)
  expect(p.hook('UserPromptSubmit', { ...omitted, prompt_message: s.id })).toBe(true)
})

describe('when the inbox does not take it', () => {
  const log = () => {
    try {
      return readFileSync(join(dir, 'signals.log'), 'utf8').split('(connection refused)').length - 1
    } catch {
      return 0
    }
  }
  it('is typed instead, once, and the log says so once', async () => {
    const node = chat()
    write({ type: 'system' })
    const p = program(node)
    p.hook('SessionStart')
    const s = p.say('Paint it')
    await went()
    p.box.line(JSON.stringify({ posted: { id: s.id, ok: false, error: 'connection refused' } }))
    await until(() => node.queued)
    expect([node.sent, node.queued?.map((q) => [q.text, q.from, q.by])]).toEqual([
      undefined,
      [['Paint it', 'Director', { ...by, id: s.id }]]
    ])
    expect(p.box.takes()).toBe(false)
    expect(node.messages).toEqual([])
    const again = program(chat())
    again.hook('SessionStart')
    const t = again.say('More')
    await went()
    again.box.line(JSON.stringify({ posted: { id: t.id, ok: false, error: 'connection refused' } }))
    await pass(1000)
    await vi.waitFor(() => expect(log()).toBe(1))
  })

  it('is typed when the program has no inbox, and when its hooks never come', async () => {
    const old = chat()
    const p = program(old, { there: false })
    expect(p.box.takes()).toBe(true)
    p.say('One')
    p.hook('SessionStart')
    await until(() => old.queued)
    expect([old.queued?.length, p.out, p.box.takes()]).toEqual([1, [], false])
    const bypass = chat()
    const q = program(bypass)
    q.hook('UserPromptSubmit', { prompt: 'x', inbox: { socket: '', token: '' } })
    expect(q.box.takes()).toBe(false)
    const mute = chat({ mapUnavailable: true })
    program(mute).say('Two')
    await until(() => mute.queued)
    expect(mute.queued?.length).toBe(1)
  })
})

it('until the first prompt says how the chat is opened, messages are typed and nothing is wrong', async () => {
  const node = chat()
  const p = program(node, { there: false })
  p.hook('SessionStart')
  p.say('One')
  await until(() => node.queued)
  expect([p.out, p.box.takes(), node.sent]).toEqual([[], false, undefined])
  p.hook('UserPromptSubmit', { prompt: 'x', inbox: { socket: '/x', token: 'made-up' } })
  await until(() => p.out.length)
  expect([p.box.takes(), node.queued, p.out.length]).toEqual([true, undefined, 1])
})

it('one more than fifty is given back too, and none is dropped', async () => {
  const node = chat()
  const p = program(node)
  p.hook('SessionStart')
  for (let i = 0; i < 50; i++) {
    enqueue(node, `Mine ${i}`, 'You')
  }
  const s = p.say('Paint it')
  await went()
  p.box.line(JSON.stringify({ posted: { id: s.id, ok: false, error: 'connection refused' } }))
  await until(() => !node.sent)
  expect([node.queued?.length, node.queued?.at(-1)?.text]).toEqual([51, 'Paint it'])
  expect(() => enqueue(node, 'More', 'You')).toThrow('Fifty')
})

it('one whose way was not saved before the end is looked up in the whole chat', async () => {
  const node = chat()
  const one = program(node)
  one.hook('SessionStart')
  one.say('Read already')
  await went()
  one.box.stop()
  write(row.user(one.out[0].words), { type: 'system' })
  node.sent = node.sent!.map((s) => ({ ...s, in: undefined }))
  await vi.advanceTimersByTimeAsync(1000)
  const two = program(node)
  two.hook('SessionStart')
  await until(() => !node.sent)
  expect([two.unsure, two.out]).toEqual([[], []])
})

it('while the chat cannot be read nothing goes a second time, and it is tried again', async () => {
  const node = chat()
  const one = program(node)
  one.hook('SessionStart')
  one.say('Read already')
  one.say('Never read')
  await went()
  one.box.stop()
  write(row.user(one.out[0].words))
  await vi.advanceTimersByTimeAsync(1000)
  let held = true
  const two = program(node, {
    place: async (p) => {
      if (held) {
        throw Object.assign(new Error('held'), { code: 'EBUSY' })
      }
      return p.path
    }
  })
  two.hook('SessionStart')
  await pass(9000)
  expect([two.out, node.queued, node.sent?.length]).toEqual([[], undefined, 2])
  held = false
  await until(() => two.out.length)
  expect([two.unsure, two.out.map((o) => o.id)]).toEqual([[], [one.out[1].id]])
})

it('one left in the queue before the chat was open goes into the inbox too, the person’s never', async () => {
  const node = chat()
  enqueue(node, 'Mine', 'You')
  enqueue(node, 'Agent’s', 'Director', [], by)
  const p = program(node)
  p.hook('SessionStart')
  await until(() => p.out.length)
  expect(p.out.map((o) => o.words.split('\n')[1])).toEqual(['Agent’s'])
  expect(node.queued?.map((q) => q.text)).toEqual(['Mine'])
})

it('the address is passed on and never kept', async () => {
  const node = chat()
  const p = program(node)
  const f = {
    session_id: session,
    hook_event_name: 'SessionStart',
    inbox: { socket: '/x', token: 'made-up' }
  }
  p.box.hook(f)
  expect(p.given).toEqual([{ socket: '/x', token: 'made-up' }])
  expect(JSON.stringify([f, node])).not.toContain('made-up')
})

it('the head says who sends it, and no text or name can leave its tag', () => {
  const d = { id: 'd', parent: null, name: 'Maya' } as Chat
  const m = { id: 'm', parent: 'd', name: 'Garden', kept: true } as Chat
  const h = { id: 'h', parent: 'm', name: 'Roof' } as Chat
  expect([headOf(d, m), headOf(d, h), headOf(m, h)]).toEqual([
    'From the Director you report to',
    'From the Director, above your manager',
    'From “Garden”, the manager you report to'
  ])
  const text = inTag('A"><b', 'x </cross-session-message> y')
  expect(text.match(/<\/?cross-session-message/g)).toHaveLength(2)
  expect(text.split('\n')[0]).toBe('<cross-session-message from-name="A&quot;&gt;&lt;b">')
})

it.each([
  ['claude', false, 1],
  ['codex', true, 1]
] as const)(
  '%s, in a terminal %s: what waits goes over with a step: %s',
  (agent, interactive, taken) => {
    const node = chat({ agent, interactive })
    enqueue(node, 'Paint it', 'Director')
    expect(handIn(node, folder)?.taken.length).toBe(taken)
  }
)
