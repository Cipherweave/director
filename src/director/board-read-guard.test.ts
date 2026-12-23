import { expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import * as items from './item-state'
import * as board from './board'
import * as team from './team'
import * as notes from './team-note'
import * as free from './free-work'
import * as turn from './turn-note'
import * as sync from './self-sync'
import * as work from './open-work'
import { selfSync as oldSync } from './fixtures/self-sync-before'
import { board as fixture } from './free-work-fixture'
import type { Board, View } from './shared'

function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
const sample = () => {
  const b = fixture(
    [
      {
        id: 'one',
        state: 'doing',
        assignee: 'h',
        given: ['h'],
        waits: 'until 2099-01-01',
        question: 'sample'
      },
      { id: 'two', state: 'done', waits: 'Owner: check reported work', waitsBy: 'h' },
      { id: 'three', state: 'doing', assignee: 'm', after: 'nothing', updated: 8 }
    ],
    [
      {
        id: 'h',
        name: 'Helper',
        parent: 'm',
        state: 'Idle',
        result: { text: 'Sample result', at: 1 }
      }
    ]
  )
  b.nodes.forEach((n, i) => {
    n.name ??= `Agent ${i}`
  })
  return b
}

test('every exported indexed reader accepts a deeply frozen board without writing to it', () => {
  const b = freeze(sample()),
    n = b.nodes[1],
    area = b.areas[0],
    item = area.checks[0]
  const view = freeze({ board: b } as View)
  const argumentsByName: Record<string, unknown> = {
    board: b,
    view,
    n,
    top: n,
    area,
    item,
    c: item,
    id: n.id,
    now: 10000000,
    agents: b.nodes,
    marks: { rows: [{ key: 'sample', id: 'h', result: 1, team: 'sample' }] }
  }
  const modules = {
    'item-state': items,
    board,
    team,
    'team-note': notes,
    'free-work': free,
    'turn-note': turn,
    'self-sync': sync,
    'open-work': work
  }
  let checked = 0
  for (const [file, exports] of Object.entries(modules)) {
    const source = readFileSync(new URL(`./${file}.ts`, import.meta.url), 'utf8')
    const pattern =
      /export (?:function (\w+)\(([^)]*)\)[^{]*\{\s*return readBoardFacts|const (\w+) = \(([^)]*)\) =>\s*readBoardFacts)/g
    for (const match of source.matchAll(pattern)) {
      const name = match[1] ?? match[3],
        params = (match[2] ?? match[4]).split(',').map((p) => p.trim().split(/[:=]/)[0].trim())
      const fn = (exports as Record<string, (...args: unknown[]) => unknown>)[name]
      expect(() => fn(...params.map((p) => argumentsByName[p])), name).not.toThrow()
      checked++
    }
  }
  expect(checked).toBeGreaterThan(20)
})

test('self sync and its immediate repeat match the previous rules across 800 changes', () => {
  vi.useFakeTimers()
  vi.setSystemTime(10000000)
  let seed = 12
  const random = (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % n
  }
  const current = sample(),
    old = structuredClone(current)
  for (let i = 0; i < 800; i++) {
    const at = random(3),
      state = ['open', 'doing', 'done'][random(3)] as 'open'
    const patch = {
      state,
      waits: ['', 'until 2099-01-01', 'Owner: check reported work', 'Helper: work'][random(4)],
      question: random(3) ? undefined : 'sample',
      after: random(3) ? undefined : 'one',
      started: random(2) ? undefined : 1,
      ready: random(4) === 0
    }
    Object.assign(current.areas[0].checks[at], patch)
    Object.assign(old.areas[0].checks[at], patch)
    expect(sync.selfSync(current)).toBe(oldSync(old))
    expect(current).toEqual(old)
    expect(sync.selfSync(current)).toBe(oldSync(old))
    expect(current).toEqual(old)
  }
  vi.useRealTimers()
})
