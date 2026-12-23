import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import * as items from './item-state'
import * as board from './board'
import * as team from './team'
import * as notes from './team-note'
import { board as fixture } from './small-board-fixture'
import type { View } from './shared'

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
    'team-note': notes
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
