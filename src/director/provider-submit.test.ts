import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import type { Chat } from './shared'
import type { Event } from './frame'
import * as upload from './upload'

const fake = vi.hoisted(() => ({ child: undefined as unknown }))
vi.mock('./runtime', () => ({
  portable: true,
  windows: false,
  bin: '/demo',
  cli: '/demo/director',
  providerPath: (path: string) => path,
  launchProgram: () => fake.child,
  stopProgram: () => {}
}))
vi.mock('./program', () => ({
  program: () => {
    throw new Error('Unexpected terminal')
  }
}))
vi.mock('./session-hooks', () => ({ sessionArgs: () => [], sessionHooks: () => () => {} }))
vi.mock('./program-events', () => ({ transcriptPath: () => undefined }))
import { provider } from './provider'

function open(agent: Chat['agent'] = 'codex', resume?: string) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    stdio: []
  })
  fake.child = child
  const writes: { method?: string }[] = []
  child.stdin.on('data', (data) => writes.push(JSON.parse(data.toString())))
  const events: Event[] = []
  let submitted!: () => void
  const submission = new Promise<void>((resolve) => {
    submitted = resolve
  })
  const node: Chat = {
    id: 'n',
    name: 'Example',
    parent: null,
    depth: 0,
    state: 'Starting',
    start: 0,
    line: '',
    agent,
    model: '',
    messages: [],
    interactive: false
  }
  const client = provider(
    '/demo',
    node,
    resume ? '' : 'Exact initial task',
    (e) => {
      events.push(e)
      if (e.submitted) {
        submitted()
      }
    },
    resume
  )
  const frame = (f: object) => child.stdout.write(`${JSON.stringify(f)}\n`)
  return { child, client, writes, events, frame, submission, node }
}

it('reports submission only after initialization and thread selection send turn/start', async () => {
  const { client, writes, events, frame, submission } = open()
  expect(writes.map((v) => v.method)).toEqual(['initialize'])
  expect(events.some((e) => e.submitted)).toBe(false)
  frame({ id: 1, result: {} })
  expect(events.some((e) => e.submitted)).toBe(false)
  frame({ id: 2, result: { approvalsReviewer: 'auto_review', thread: { id: 'thread' } } })
  await submission
  expect(writes.map((v) => v.method)).toEqual([
    'initialize',
    'initialized',
    'thread/start',
    'turn/start'
  ])
  expect(events.filter((e) => e.submitted)).toEqual([{ submitted: true }])
  client.stop()
})

it('never reports a submission if the app server exits before initialization', () => {
  const { child, writes, events } = open()
  child.emit('close', 1)
  expect(writes.map((v) => v.method)).toEqual(['initialize'])
  expect(events.some((e) => e.submitted)).toBe(false)
  expect(events.some((e) => e.failure)).toBe(true)
})

it('rejects an unexpected Claude chat before it can replace the saved conversation', () => {
  const { client, writes, events, frame } = open('claude', 'saved-chat')
  frame({ type: 'system', subtype: 'init', session_id: 'empty-new-chat' })
  expect(events).toEqual([{ rejected: true }])
  expect(writes).toEqual([])
  client.stop()
})

it('does not report a submission when stopped while attachment content is loading', async () => {
  const { client, writes, events, frame, submission } = open()
  frame({ id: 1, result: {} })
  frame({ id: 2, result: { approvalsReviewer: 'auto_review', thread: { id: 'thread' } } })
  await submission
  let reading!: () => void
  const started = new Promise<void>((resolve) => {
    reading = resolve
  })
  let finish!: (value: Awaited<ReturnType<typeof upload.content>>) => void
  const content = vi.spyOn(upload, 'content').mockImplementationOnce(() => {
    reading()
    return new Promise((resolve) => {
      finish = resolve
    })
  })
  try {
    const sending = client.ask('Next task')
    await started
    client.stop()
    finish([{ type: 'text', text: 'Next task' }])
    await sending
    expect(writes.map((v) => v.method)).toEqual([
      'initialize',
      'initialized',
      'thread/start',
      'turn/start'
    ])
    expect(events.filter((e) => e.submitted)).toEqual([{ submitted: true }])
  } finally {
    content.mockRestore()
    client.stop()
  }
})

async function working() {
  const opened = open()
  opened.frame({ id: 1, result: {} })
  opened.frame({ id: 2, result: { approvalsReviewer: 'auto_review', thread: { id: 'thread' } } })
  await opened.submission
  opened.frame({ method: 'turn/started', params: { threadId: 'thread', turn: { id: 'turn-1' } } })
  await new Promise((done) => setTimeout(done, 20))
  opened.node.queued = [
    { text: 'Split the work', from: 'Director', at: 1 },
    { text: 'Later', from: 'Timer', at: 2 }
  ]
  return opened
}

it('a working Codex session leaves waiting messages for its next hook', async () => {
  const { client, writes, node, frame, events } = await working()
  const count = writes.length
  frame({
    method: 'item/completed',
    params: { threadId: 'thread', item: { type: 'agentMessage', text: 'Still working.' } }
  })
  await new Promise((done) => setTimeout(done, 20))
  expect(writes).toHaveLength(count)
  expect(writes.some((v) => v.method === 'turn/steer')).toBe(false)
  expect(node.queued?.map((q) => q.text)).toEqual(['Split the work', 'Later'])
  expect(node.messages).toEqual([])
  expect(events.some((e) => e.failure)).toBe(false)
  client.stop()
})

it.each(['completed', 'closed'])(
  'waiting Codex messages stay queued in order when the turn is %s',
  async (how) => {
    const { client, node, frame, events } = await working()
    if (how === 'completed') {
      frame({
        method: 'turn/completed',
        params: { threadId: 'thread', turn: { id: 'turn-1', status: 'completed' } }
      })
      await new Promise((done) => setTimeout(done, 20))
      expect(events.some((e) => e.failure)).toBe(false)
    } else {
      client.stop()
    }
    expect(node.queued?.map((q) => q.text)).toEqual(['Split the work', 'Later'])
    expect(node.messages).toEqual([])
    client.stop()
  }
)

it('reads the keeper on stderr and reports an exit before the provider starts', () => {
  const { child, client, events } = open()
  const keeper = { state: 'waiting', short: 'memory', since: 1, checked: false }
  child.stderr.write(JSON.stringify({ keeper }) + '\n')
  expect(events).toEqual([{ keeper }])
  child.emit('close', 1)
  expect(events.at(-1)?.failure).toMatch(/Provider stopped/)
  child.stderr.write(JSON.stringify({ keeper: { ...keeper, state: 'running' } }) + '\n')
  expect(events).toHaveLength(2)
  client.stop()
})
