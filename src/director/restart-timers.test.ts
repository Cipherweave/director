// What a restart does to working time and to the agents that were working: the clock stands
// still while the app is closed or the agent is paused, and one Continue wakes them all, once.
import { describe, expect, it, vi } from 'vitest'

vi.mock('./signals', () => ({ recorder: () => () => undefined }))
import { CONTINUE, sleepers, wake } from './resume'
import { saveBoard, type Board, type Chat } from './shared'
import { track } from './worktime'

const node = (name: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id: name,
    parent,
    name,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: parent ? 1 : 0,
    messages: [],
    interactive: true,
    ...extra
  }) as Chat

/** What the app does to a saved board when it opens: every session is paused, none held. */
const reopened = (nodes: Chat[]) =>
  nodes.map((n) => ({
    ...n,
    cut: n.cut || n.state === 'Working' || n.state === 'Waiting for you' || undefined,
    state: 'Paused' as const
  }))

describe('working time across a pause and a restart', () => {
  it('stands still while paused, however long, and counts again only from the moment it works', () => {
    const n = node('Site', 'Director', { state: 'Working' })
    track([n], 1000)
    n.state = 'Paused'
    track([n], 31000)
    expect(n.worked).toBe(30000)
    track([n], 31000 + 3600000)
    expect(n.worked).toBe(30000)
    n.state = 'Working'
    track([n], 31000 + 3600000)
    n.state = 'Idle'
    track([n], 31000 + 3600000 + 5000)
    expect(n.worked).toBe(35000)
  })
  it('keeps the stretch it was in when the app closed, and none of the time the app was closed', () => {
    const real = Date.now
    const T = 1_000_000_000_000
    try {
      Date.now = () => T + 40000
      const n = node('Site', 'Director', { state: 'Working', worked: 5000, workingSince: T })
      const saved = saveBoard({ nodes: [n], areas: [] } as unknown as Board).nodes[0]
      expect([saved.worked, saved.workingSince]).toEqual([45000, undefined])
      // Saving does not change the live row, and saving twice does not count the stretch twice.
      expect(n.workingSince).toBe(T)
      expect(saveBoard({ nodes: [n], areas: [] } as unknown as Board).nodes[0].worked).toBe(45000)
      // A day later the app opens: the row is paused and its clock has not moved.
      const back = reopened([saved])[0]
      track([back], T + 86_400_000)
      track([back], T + 2 * 86_400_000)
      expect(back.worked).toBe(45000)
      expect(back.workingSince).toBeUndefined()
    } finally {
      Date.now = real
    }
  })
})

describe('one Continue after a restart', () => {
  const board = () =>
    reopened([
      node('Director', null, { state: 'Working' }),
      node('Prices', 'Director', { kept: true, state: 'Working' }),
      node('Notes', 'Director', { kept: true, state: 'Waiting for you' }),
      node('Worker', 'Prices', { state: 'Working' }),
      node('Quiet', 'Director', { kept: true, state: 'Idle' }),
      node('Pinned', 'Director', { kept: true, state: 'Working', held: true }),
      node('Check', 'Director', { helper: 'Speed', state: 'Working' }),
      node('Away', 'Director', { kept: true, away: 1 as never }),
      node('Other tab', null, { state: 'Working' })
    ])
  function host() {
    const told: string[] = []
    const launched: string[] = []
    return {
      told,
      launched,
      launch: (n: Chat) => {
        launched.push(n.name)
        n.state = 'Starting'
      },
      say: (n: Chat, text: string) => {
        told.push(`${n.name}: ${text}`)
        n.state = 'Working'
      }
    }
  }
  it('wakes every agent that was working under the Director, however deep, and nobody else', () => {
    const nodes = board()
    const h = host()
    const list = sleepers(nodes, nodes[0])
    expect(list.map((n) => n.name)).toEqual([
      'Director',
      'Prices',
      'Notes',
      'Worker',
      'Quiet',
      'Away'
    ])
    expect(wake(list, h, () => undefined)).toBe(6)
    expect(h.launched).toEqual(['Director', 'Prices', 'Notes', 'Worker', 'Quiet', 'Away'])
    // The person's pause, a finished helper check and another tab stay as they were.
    expect(nodes.filter((n) => n.state === 'Paused').map((n) => n.name)).toEqual([
      'Pinned',
      'Check',
      'Other tab'
    ])
  })
  it('tells each agent that was cut off to go on exactly once, and a second Continue changes nothing', () => {
    const nodes = board()
    const h = host()
    wake(sleepers(nodes, nodes[0]), h, () => undefined)
    const cut = nodes.filter((n) => n.queued?.some((q) => q.text === CONTINUE)).map((n) => n.name)
    expect(cut).toEqual(['Director', 'Prices', 'Notes', 'Worker'])
    for (const n of nodes) {
      expect(n.queued?.filter((q) => q.text === CONTINUE).length ?? 0).toBeLessThanOrEqual(1)
    }
    expect(sleepers(nodes, nodes[0])).toEqual([])
    expect(wake(sleepers(nodes, nodes[0]), h, () => undefined)).toBe(0)
    expect(h.launched).toHaveLength(6)
  })
  it('opens the rest when one cannot start, and says why on that one', () => {
    const nodes = board()
    const h = host()
    const launch = h.launch
    h.launch = (n: Chat) => {
      if (n.name === 'Prices') {
        throw new Error('The program is missing.')
      }
      launch(n)
    }
    expect(wake(sleepers(nodes, nodes[0]), h, () => undefined)).toBe(5)
    expect(nodes.find((n) => n.name === 'Prices')?.line).toBe('The program is missing.')
  })
})
