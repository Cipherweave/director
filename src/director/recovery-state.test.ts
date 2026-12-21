import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fake, node, reopened, start } from './comeback-fixture'
import { workers } from './workers'
import { flags } from './commands'
import { releaseChildren } from './native'
import { unsentStart } from './queue'
import { saveBoard, type View } from './shared'

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(fake, { starts: [], asked: [], helper: '', have: ['claude'] })
})
afterEach(() => vi.useRealTimers())

it.each(['manager', 'helper'])(
  'a %s closed during its removal animation never restarts',
  async (kind) => {
    const root = node('Director', null)
    const queued = node('Garden', root.id, {
      kept: kind === 'manager',
      agent: 'codex',
      state: 'Starting',
      coming: 'queued',
      deferred: { text: 'canceled work', returning: false, files: [] },
      first: { text: 'canceled work', at: 1 },
      outgoing: { text: 'canceled work', from: 'Director' }
    })
    const view = reopened([root, queued])
    const n = view.board.nodes[1]
    let snapshot: View | undefined
    const update = () => {
      if (n.retired && !n.archived) {
        snapshot = reopened(view.board.nodes)
      }
    }
    const team = workers(
      view,
      update,
      new Map(),
      () => {},
      () => ({ queued: false }),
      (n) => {
        n.deferred = unsentStart(n)
      },
      () => false,
      () => {},
      { tell: () => {}, ask: () => {}, tick: () => {} }
    )
    const closed =
      kind === 'manager'
        ? team.route(
            view.board.nodes[0],
            'manager-remove',
            flags(['--name', 'Garden', '--force', 'yes'])
          )
        : team.finish(n, 'Canceled')
    await vi.advanceTimersByTimeAsync(0)
    expect(snapshot).toBeDefined()
    const restored = snapshot!
    const { done } = await start([restored])
    await vi.advanceTimersByTimeAsync(10000)
    await closed
    expect(await done).toBe(1)
    expect(fake.starts.map((n) => n.id)).toEqual(['Director'])
    expect(restored.board.nodes[1].archived).toBe(true)
    expect(restored.board.nodes[1].deferred).toBeUndefined()
    expect(restored.board.nodes[1].first).toBeUndefined()
  }
)

it('retiring an owner stops all observed descendants but preserves independent sessions', () => {
  const owner = node('Director', null)
  const child = node('Child', owner.id, { observed: 'child', state: 'Working' })
  const grandchild = node('Grandchild', child.id, { observed: 'grandchild', state: 'Working' })
  const independent = node('Other', owner.id, { state: 'Working' })
  const otherChild = node('Other child', independent.id, { observed: 'other', state: 'Working' })
  const view = reopened([owner, child, grandchild, independent, otherChild])
  releaseChildren(view, view.board.nodes[0], () => {})
  expect(view.board.nodes.map((n) => [n.state, !!n.retired])).toEqual([
    ['Idle', false],
    ['Stopped', true],
    ['Stopped', true],
    ['Working', false],
    ['Working', false]
  ])
  const saved = saveBoard(view.board)
  expect(saved.nodes[2].state).toBe('Stopped')
})
