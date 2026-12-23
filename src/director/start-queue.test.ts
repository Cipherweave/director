import { EventEmitter } from 'node:events'
import { lifetime } from './program-lifetime'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { assess } from '../shared/agent-map/resources'
import { cancelStart, scheduleCheckedStart } from './start-queue'
import { checkStart } from './capacity'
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
  // One Codex was seen to open here before, so the next ones may open side by side.
  const from = Date.now() - 60000
  rooms.start({ id: 'seen', agent: 'codex', side: 'own' }, from)
  for (let s = 0; s <= 40; s += 2) {
    const memory = Math.min(s * 50, 200) * mib
    const seen = { id: 'seen', name: '', since: from, measured: true, memory, cpu: 0 }
    rooms.reading(from + s * 1000, [{ ...seen, processes: [] }])
  }
  rooms.reading(from + 42000, [])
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

const flush = () => vi.advanceTimersByTimeAsync(1)
// Another agent runs, so a start here is never the first one.
const busy = () =>
  rooms.reading(Date.now(), [
    { id: 'other', name: '', since: 0, measured: true, memory: 0, cpu: 0, processes: [] }
  ])

it('opens side by side whatever fits, and the next as soon as there is memory', async () => {
  // 1 GB stays, 2816 for each: two fit.
  fake.free = 1024 + 2 * 2816
  const launch = tab()
  launch(node('a'), '1')
  launch(node('b'), '2')
  launch(node('c'), '仕事')
  await flush()
  expect(fake.starts).toEqual(['a:1', 'b:2'])
  expect(nodes[2].line).toMatch(/^Queued\. Not enough free memory/)
  fake.free += 2816
  await vi.advanceTimersByTimeAsync(3000)
  expect(fake.starts).toEqual(['a:1', 'b:2', 'c:仕事'])
})

it('opens one that has its place at once, and a forced one without room', async () => {
  fake.free = 1000
  busy()
  await expect(checkStart(false, false, { agent: 'codex' })).rejects.toThrow(/memory/)
  const admitted = await checkStart(true, true, { agent: 'codex' })
  const n = node('admitted')
  n.slot = admitted?.slot
  tab()(n, 'a')
  expect(fake.starts).toEqual(['admitted:a'])
  tab()(node('forced'), 'b', false, [], true)
  await flush()
  expect(fake.starts).toEqual(['admitted:a', 'forced:b'])
})

it('says so when a Codex stays silent, and nobody else waits for it', async () => {
  silent.add('silent')
  tab()(node('silent'), '任务')
  tab()(node('later'), 'job')
  await vi.advanceTimersByTimeAsync(44000)
  expect(fake.starts).toEqual(['silent:任务', 'later:job'])
  expect(failed).toEqual([])
  await vi.advanceTimersByTimeAsync(2000)
  expect(failed).toEqual(['silent'])
  expect(nodes[0].deferred?.text).toBe('任务')
})

it('a cancelled start leaves nothing behind, whatever its program still does', async () => {
  silent.add('gone')
  busy()
  const gone = node('gone')
  tab()(gone, '')
  await flush()
  expect(rooms.flying()).toBe(1)
  cancelStart(gone)
  expect(rooms.flying()).toBe(0)
  hosts.get('gone')!.stdout.emit('data', Buffer.from('late'))
  tab()(node('next'), 'a')
  await flush()
  expect(fake.starts).toEqual(['gone:', 'next:a'])
  await vi.advanceTimersByTimeAsync(60000)
  hosts.get('gone')!.emit('close')
  expect(rooms.flying()).toBe(1)
  expect(failed).toEqual([])
})

it('releases a failed start, and restores an untouched task exactly once', async () => {
  const launch = tab()
  launch(node('top'), '')
  launch(node('broken'), 'a')
  await flush()
  expect(failed).toEqual(['broken'])
  expect(rooms.flying()).toBe(1)
  busy()
  fake.free = 100
  const removed = node('removed')
  launch(removed, 'b')
  const held = node('held')
  held.outgoing = { text: 'c', from: 'Manager' }
  held.first = { text: 'c plus instructions', at: Date.now() }
  launch(held, held.first.text)
  const saved = JSON.parse(JSON.stringify(saveBoard(view.board))).nodes.at(-1) as Chat
  cancelStart(held)
  cancelStart(removed)
  nodes.push(saved)
  saved.state = 'Paused'
  fake.free = 8000
  expect(resume(saved, { launch, say: () => undefined })).toBe(true)
  await vi.advanceTimersByTimeAsync(3000)
  expect(fake.starts).toEqual(['top:', 'broken:a', 'held:c plus instructions'])
  expect(saved.queued).toBeUndefined()
  expect(saved.outgoing?.from).toBe('Manager')
})

it('does not count the wait for memory as the time a first task had', async () => {
  busy()
  fake.free = 100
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
  await vi.advanceTimersByTimeAsync(20000)
  expect(fresh.line).toMatch(/memory/)
  fake.free = 8000
  await vi.advanceTimersByTimeAsync(3000)
  expect(fake.starts).toEqual(['new:仕事'])
  expect(Date.now() - fresh.first.at).toBeLessThan(3000)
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
