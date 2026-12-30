// The whole way inside the app: the hosts of all agents go silent at once, Ubuntu does not answer
// twice, then it does. Only the programs, the check of Ubuntu and the clock are stand-ins.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'

type Start = { id: string; resume?: string; receive: (e: object) => void }
const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return { starts: [] as Start[], answers: [] as boolean[], tries: 0 }
})
vi.mock('./signals', () => ({
  critical: vi.fn(),
  recorder: () => () => undefined,
  audit: () => undefined,
  configureSignals: () => undefined,
  claudeContextEnabled: () => false,
  helperDiagnostic: () => undefined,
  hookName: (name: string) => name
}))
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  windows: true,
  discover: async (v: object) => Object.assign(v, { available: ['claude'] })
}))
vi.mock('./first-run', () => ({ ubuntuInstalled: async () => true }))
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined,
  preflight: async () => {
    fake.tries++
    if (!(fake.answers.shift() ?? true)) {
      throw new Error('no answer')
    }
  }
}))
vi.mock('./provider', () => ({
  provider: (
    _folder: string,
    n: { id: string },
    _prompt: string,
    receive: Start['receive'],
    resume: string | undefined
  ) => {
    fake.starts.push({ id: n.id, resume, receive })
    return {
      token: n.id,
      screen: `screen-${fake.starts.length}`,
      stop: () => undefined,
      ask: vi.fn()
    }
  }
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { sessions } from './sessions'
import { critical } from './signals'
import { LOST } from './ubuntu-link'
import { resume } from './resume'
import type { Chat, View } from './shared'

const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    conversation: randomUUID(),
    state: 'Paused',
    line: '',
    start: 0,
    depth: parent ? 1 : 0,
    messages: [],
    interactive: true,
    kept: true,
    ...extra
  }) as Chat

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(fake, { starts: [], answers: [false, false], tries: 0 })
})
afterEach(() => vi.useRealTimers())

it('opens every agent again with its own chat and types nothing for anyone', async () => {
  const nodes = [
    node('Director', null),
    node('Garden', 'Director'),
    node('Kitchen', 'Director'),
    node('Pond', 'Director')
  ]
  const chats = nodes.map((n) => n.conversation)
  const view = {
    board: { nodes, areas: [], run: 'r' },
    folder: '/home/demo/garden',
    wsl: true,
    available: ['claude'],
    roles: { director: '', manager: '' },
    quotas: {}
  } as unknown as View
  const host = sessions(view, () => undefined)
  nodes.forEach((n) => host.launch(n, '', true))
  Object.assign(nodes[0], { state: 'Idle', ready: true })
  Object.assign(nodes[1], { state: 'Working', ready: true })
  Object.assign(nodes[2], { state: 'Idle', ready: true })
  Object.assign(nodes[3], { state: 'Idle', ready: true })
  nodes.push(
    node('Water', 'Kitchen', {
      observed: 'x',
      helper: 'Process',
      state: 'Working',
      command: 'sh water.sh'
    })
  )
  const first = fake.starts.splice(0)
  expect(first).toHaveLength(4)
  first.forEach((s) => s.receive({ failure: 'The host went.', gone: 'silent' }))
  await vi.advanceTimersByTimeAsync(1600)
  expect(nodes.slice(0, 4).map((n) => [n.state, n.line])).toEqual(
    Array.from({ length: 4 }, () => ['Paused', LOST])
  )
  // Nothing about it stands in Chat, and nobody is opened while Ubuntu is away.
  expect(nodes.flatMap((n) => n.messages)).toEqual([])
  expect(fake.starts).toEqual([])
  // The person pauses one meanwhile: it stays so.
  nodes[3].held = true
  await vi.advanceTimersByTimeAsync(20000)
  expect(fake.tries).toBe(3)
  expect(fake.starts.map((s) => [s.id, s.resume])).toEqual([
    ['Director', chats[0]],
    ['Garden', chats[1]],
    ['Kitchen', chats[2]]
  ])
  expect(view.setupNotice).toBe('Ubuntu answers again. 3 agents open again.')
  expect(nodes.flatMap((n) => n.queued ?? [])).toEqual([])
  expect(nodes.flatMap((n) => n.messages)).toEqual([])
  expect(nodes[3].state).toBe('Paused')
  // The late words of a host that is gone already change nothing.
  first[0].receive({ failure: 'again', gone: 'silent' })
  await vi.advanceTimersByTimeAsync(120000)
  expect(fake.starts).toHaveLength(3)
})

it('leaves an unexpected program exit paused until the person continues that chat', async () => {
  const n = node('Director', null)
  const view = {
    board: { nodes: [n], areas: [], run: 'r' },
    folder: '/home/demo/garden',
    wsl: true,
    available: ['claude'],
    roles: { director: '' },
    quotas: {}
  } as unknown as View
  const host = sessions(view, () => undefined)
  host.launch(n, '', true)
  n.state = 'Working'
  const conversation = n.conversation
  const endedAt = Date.now()
  fake.starts[0].receive({ failure: 'The program exited with code 1.' })
  await vi.advanceTimersByTimeAsync(60000)

  expect(fake.starts).toHaveLength(1)
  expect(n).toMatchObject({ state: 'Paused', end: endedAt, cut: true })
  expect(n.line).toContain('The program exited with code 1.')
  expect(resume(n, host)).toBe(true)
  expect(fake.starts).toHaveLength(2)
  expect(fake.starts[1].resume).toBe(conversation)
  host.close(n)
})

it('puts a manager wake on its chat queue and delivers it when its prompt is clear', () => {
  const director = node('Director', null)
  const manager = node('Garden', director.id, { state: 'Idle', interactive: false })
  const dependency = { id: 'soil', text: 'Check soil', state: 'open', revision: 0 }
  const job = { id: 'seed', text: 'Plant seeds', state: 'doing', after: dependency.id, revision: 0 }
  const view = {
    board: {
      nodes: [director, manager],
      areas: [{ id: 'garden', name: 'Garden', manager: manager.id, checks: [dependency, job] }],
      run: 'r'
    },
    folder: '/demo',
    quotas: {}
  } as unknown as View
  const host = sessions(view, () => undefined)
  const ask = vi.fn().mockImplementationOnce(() => {
    throw new Error('Prompt changed')
  })
  host.clients.set(manager.id, { ask } as unknown as NonNullable<
    ReturnType<typeof host.clients.get>
  >)
  host.wake()
  dependency.state = 'done'
  host.wake()
  const line = 'The wait of your row "Plant seeds" is over: the row "Check soil" is done.'
  expect(manager.queued).toEqual([{ text: line, from: 'Director app', at: Date.now() }])

  manager.draftPending = true
  host.deliver(manager)
  manager.draftPending = false
  manager.question = true
  host.deliver(manager)
  manager.question = false
  manager.state = 'Working'
  host.deliver(manager)
  expect(ask).toHaveBeenCalledTimes(1)

  manager.state = 'Idle'
  host.deliver(manager)
  expect(ask).toHaveBeenCalledTimes(2)
  expect(ask).toHaveBeenLastCalledWith(line, [])
  expect(manager.queued).toEqual([])
})

it.each([true, false])(
  'logs an ending with a pending message only if unexpected (%s)',
  (expectedEnd) => {
    vi.mocked(critical).mockClear()
    const n = node('Garden', null)
    const view = {
      board: { nodes: [n], areas: [], run: 'r' },
      folder: '/home/demo/garden',
      wsl: true,
      available: ['claude'],
      roles: { director: '', manager: '' },
      quotas: {}
    } as unknown as View
    const host = sessions(view, () => undefined)
    host.launch(n, '', true)
    Object.assign(n, {
      state: 'Working',
      ready: true,
      outgoing: { text: 'Paint the door', from: 'You', files: [], at: Date.now() }
    })
    fake.starts[0].receive({ failure: 'The terminal ended.', expectedEnd })

    if (expectedEnd) {
      expect(critical).not.toHaveBeenCalled()
    } else {
      expect(vi.mocked(critical).mock.calls).toEqual([
        ['chat ended', 'sessions'],
        ['message failed', 'sessions']
      ])
    }
  }
)
