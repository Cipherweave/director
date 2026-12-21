import { EventEmitter } from 'node:events'
import { lifetime } from './program-lifetime'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { assess } from '../shared/agent-map/resources'
import { cancelStart, roomFor, scheduleCheckedStart } from './start-queue'
import { checkStart, releaseSlot } from './capacity'
import { rooms } from './room-state'
import { firstTasks } from './first-task'
import { saveBoard, type Chat, type View } from './shared'
import { launcher } from './session-launch'
import { resume } from './resume'
import type { Event } from './frame'

const fake = vi.hoisted(() => ({ starts: [] as string[], free: 8000 }))
vi.mock('./commands', () => ({ verify: () => undefined }))
vi.mock('./runtime', () => ({ cli: '', windows: false, roleText: () => '' }))
vi.mock('./usage', () => ({
  measure: async () => reading(fake.free),
  startReading: async () => reading(fake.free)
}))
vi.mock('./provider', () => ({
  provider: (_folder: string, n: Chat, text: string, receive: (e: Event) => void) => {
    receivers.set(n.id, receive)
    fake.starts.push(`${n.name}:${text}`)
    if (n.name === 'broken') {
      throw new Error('failed')
    }
    const host = Object.assign(new EventEmitter(), { stdout: new EventEmitter() })
    hosts.set(n.name, host)
    const life = lifetime(host as never, () => undefined, 4200)
    return {
      screen: n.name,
      watchStart(output: () => void, closed: () => void) {
        life.watchStart(output, closed)
        if (!silent.has(n.name)) {
          host.stdout.emit('data', Buffer.from('Codex'))
        }
      }
    }
  }
}))

const mib = 1024 ** 2
const memory = (free: number) => ({ total: 16000 * mib, free: free * mib })
const reading = (free: number) => ({
  ...assess({ at: Date.now(), memory: memory(free), agents: [], limits: [] }),
  miss: {}
})
const nodes: Chat[] = []
const hosts = new Map<string, EventEmitter & { stdout: EventEmitter }>()
const silent = new Set<string>()
const receivers = new Map<string, (e: Event) => void>()
function node(name: string) {
  const n: Chat = {
    id: name,
    name,
    agent: 'codex',
    interactive: true,
    messages: [],
    line: '',
    parent: null,
    depth: 0,
    model: '',
    start: Date.now(),
    state: 'Starting'
  }
  nodes.push(n)
  return n
}
const view = {
  folder: '/tmp/director-start-demo',
  available: ['codex'],
  roles: {},
  board: { nodes, areas: [] }
} as unknown as View
const failed: string[] = []
const tab = () =>
  launcher(
    view,
    new Map(),
    (n) => failed.push(n.name),
    () => undefined
  )
beforeEach(() => {
  vi.useFakeTimers()
  fake.starts = []
  fake.free = 8000
  failed.length = 0
})
afterEach(() => {
  nodes.splice(0).forEach(cancelStart)
  hosts.forEach((host) => host.emit('close'))
  hosts.clear()
  silent.clear()
  receivers.clear()
  rooms.reading(Date.now() + 1, [])
  vi.useRealTimers()
})

it('fits the next peak exactly on both hosts and keeps the active reservation across samples', () => {
  const sample = (free: number) =>
    roomFor({ ...reading(12000), windows: memory(free), wsl: memory(10000) })
  expect(sample(6048).room).toBe(1)
  expect(sample(6048).room).toBe(1)
  expect(sample(6047).room).toBe(0)
  expect(sample(6548).room).toBe(2)
  const first = node('a')
  tab()(first, '')
  vi.advanceTimersByTime(12000)
  expect(sample(8095).room).toBe(0)
  expect(sample(8096).room).toBe(1)
  cancelStart(first)
  expect(sample(6048).room).toBe(0)
  hosts.get('a')!.emit('close')
  expect(sample(6048).room).toBe(1)
})

it('refuses a fresh start one MiB short, honors a manual override and keeps forced starts apart', async () => {
  fake.free = 6047
  await expect(checkStart(false, false, { agent: 'codex' })).rejects.toThrow(/memory/)
  const admitted = await checkStart(true, true, { agent: 'codex' })
  expect(admitted?.room).toBe(0)
  releaseSlot(admitted?.slot)
  const launch = tab()
  launch(node('one'), 'a', false, [], true)
  launch(node('two'), 'b', false, [], true)
  await vi.advanceTimersByTimeAsync(19999)
  expect(fake.starts).toEqual(['one:a'])
  await vi.advanceTimersByTimeAsync(1)
  expect(fake.starts).toEqual(['one:a', 'two:b'])
})

it('protects a delayed program through its first output even when it asks a human', async () => {
  silent.add('slow')
  const first = node('slow')
  tab()(first, '')
  expect(roomFor(reading(8095)).room).toBe(0)
  tab()(node('later'), '仕事')
  await vi.advanceTimersByTimeAsync(34000)
  expect(fake.starts).toEqual(['slow:'])
  first.question = true
  hosts.get('slow')!.stdout.emit('data', Buffer.from('Hooks need review'))
  await vi.advanceTimersByTimeAsync(19999)
  expect(roomFor(reading(8095), true).room).toBe(0)
  expect(fake.starts).toEqual(['slow:'])
  hosts.get('slow')!.stdout.emit('data', Buffer.from('Review hooks'))
  await vi.advanceTimersByTimeAsync(1)
  expect(fake.starts).toEqual(['slow:', 'later:仕事'])
  hosts.get('slow')!.emit('close')
  expect(roomFor(reading(8095)).room).toBe(0)
})

it('keeps a silent host charged after timeout until closure is confirmed', async () => {
  silent.add('silent')
  const first = node('silent')
  tab()(first, '任务')
  tab()(node('later'), 'job')
  fake.free = 6048
  await vi.advanceTimersByTimeAsync(50000)
  expect(failed).toEqual(['silent'])
  expect(first.deferred?.text).toBe('任务')
  expect(fake.starts).toEqual(['silent:任务'])
  expect(roomFor(reading(6048), true).room).toBe(0)
  hosts.get('silent')!.emit('close')
  await vi.advanceTimersByTimeAsync(3000)
  expect(fake.starts).toEqual(['silent:任务', 'later:job'])
})

it('rechecks the peak interval if the host clock moves back after output', async () => {
  tab()(node('first'), '')
  tab()(node('second'), '')
  await vi.advanceTimersByTimeAsync(5000)
  vi.setSystemTime(Date.now() - 1800)
  await vi.advanceTimersByTimeAsync(16799)
  expect(fake.starts).toEqual(['first:'])
  expect(roomFor(reading(8095), true).room).toBe(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(fake.starts).toEqual(['first:', 'second:'])
})

it('holds a fresh task behind a restored chat in another tab until both time and memory allow', async () => {
  const old = node('old')
  tab()(old, '', true)
  const fresh = node('new')
  fresh.first = { text: '仕事', at: Date.now() }
  fresh.outgoing = { text: '仕事', from: 'You' }
  tab()(fresh, '仕事')
  firstTasks(nodes, Date.now() + 100000, {
    again: () => {
      throw new Error('early retry')
    },
    tell: () => undefined
  })
  rooms.reading(Date.now() + 1, [
    {
      id: old.id,
      name: old.name,
      since: old.start,
      measured: true,
      memory: 500 * mib,
      cpu: 0,
      processes: []
    }
  ])
  fake.free = 6047
  await vi.advanceTimersByTimeAsync(20000)
  expect(fresh.line).toMatch(/memory/)
  expect(fake.starts).toEqual(['old:'])
  fake.free = 6048
  await vi.advanceTimersByTimeAsync(3000)
  expect(fake.starts).toEqual(['old:', 'new:仕事'])
  expect(fresh.first.at).toBe(Date.now())
})

it('releases a cancelled and a failed start, and restores an untouched task exactly once', async () => {
  const launch = tab()
  const top = node('top')
  launch(top, '')
  launch(node('broken'), 'a')
  const removed = node('removed')
  launch(removed, 'b')
  const held = node('held')
  held.outgoing = { text: 'c', from: 'Manager' }
  held.first = { text: 'c plus instructions', at: Date.now() }
  launch(held, held.first.text)
  const saved = JSON.parse(JSON.stringify(saveBoard(view.board))).nodes.at(-1) as Chat
  cancelStart(held)
  cancelStart(removed)
  launch(node('last'), 'd')
  cancelStart(top)
  hosts.get('top')!.emit('close')
  await vi.advanceTimersByTimeAsync(1)
  expect(failed).toEqual(['broken'])
  expect(fake.starts).toEqual(['top:', 'broken:a', 'last:d'])
  nodes.push(saved)
  saved.state = 'Paused'
  expect(resume(saved, { launch, say: () => undefined })).toBe(true)
  await vi.advanceTimersByTimeAsync(19998)
  expect(fake.starts).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(1)
  expect(fake.starts.at(-1)).toBe('held:c plus instructions')
  expect(saved.queued).toBeUndefined()
  expect(saved.outgoing?.from).toBe('Manager')
})

it('keeps a chat-mode assignment through dispatch and clears it only on submission', async () => {
  const n = node('chat-mode')
  n.interactive = false
  tab()(n, 'Keep this exact task')
  await vi.advanceTimersByTimeAsync(1)
  expect(fake.starts).toEqual(['chat-mode:Keep this exact task'])
  expect(n.deferred?.text).toBe('Keep this exact task')
  const saved = JSON.parse(JSON.stringify(saveBoard(view.board))).nodes.at(-1)
  expect(saved.deferred.text).toBe('Keep this exact task')
  receivers.get(n.id)!({ conversation: 'new-chat' })
  expect(n.deferred?.text).toBe('Keep this exact task')
  receivers.get(n.id)!({ submitted: true })
  expect(n.deferred).toBeUndefined()
  expect(saveBoard(view.board).nodes.at(-1)?.deferred).toBeUndefined()
})

it('holds even the first replacement until its fresh capacity check allows it, and cancellation prevents opening', async () => {
  const n = node('replacement')
  let reason = 'No room'
  const started = vi.fn(() => ({ watchStart: () => {} }))
  scheduleCheckedStart(n, {
    start: started,
    check: async () => reason,
    silent: () => {},
    failed: () => {},
    update: () => {}
  })
  await vi.advanceTimersByTimeAsync(0)
  expect(started).not.toHaveBeenCalled()
  expect(n.line).toBe('Queued. No room')
  cancelStart(n)
  reason = ''
  await vi.advanceTimersByTimeAsync(3000)
  expect(started).not.toHaveBeenCalled()
})
