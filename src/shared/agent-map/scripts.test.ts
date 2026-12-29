import { describe, expect, it } from 'vitest'
import { mapScripts } from './scripts'
import { placed, reading } from './branches'
import type { AgentNode } from './types'

const node = (id: string, parent: string | null, extra: Partial<AgentNode> = {}): AgentNode => ({
  id,
  parent,
  name: id,
  agent: 'claude',
  state: 'Working',
  line: '',
  start: 1,
  model: '',
  ...extra
})
const task = (id: string, parent: string) => node(id, parent, { agent: 'task' })
const director = node('director', null)
const manager = node('manager', 'director')

describe('background scripts on the map', () => {
  it.each([0, 1, 3, 12])('assigns %i scripts to their agent', (count) => {
    const agents = [director, manager]
    const scripts = Array.from({ length: count }, (_, i) => task(`script ${i}`, 'manager'))
    const grouped = mapScripts(agents, [...agents, ...scripts])
    expect(grouped.get('manager')).toEqual(count ? scripts : undefined)
    expect(grouped.has('director')).toBe(false)
  })

  it('uses the subagent, its closest visible ancestor, or the Director', () => {
    const sub = node('subagent', 'manager')
    const closing = node('closing', 'manager', { closing: true })
    const archived = node('archived', 'closing', { archived: true })
    const direct = task('direct', 'subagent')
    const moved = task('moved', 'archived')
    const stray = task('stray', 'unknown')
    const stopped = { ...task('stopped', 'manager'), state: 'Done' as const }
    const agents = [director, manager, sub, closing]
    const grouped = mapScripts(agents, [...agents, archived, direct, moved, stray, stopped])
    expect([...grouped]).toEqual([
      ['subagent', [direct]],
      ['manager', [moved]],
      ['director', [stray]]
    ])
  })

  it('keeps an agent more row alongside helpers without any script slots or connector gaps', () => {
    const helpers = [node('first', 'manager'), node('second', 'manager')]
    const more = node('more', 'manager', { agent: 'more', name: '1 more' })
    const agents = [director, manager, ...helpers, more]
    const scripts = [task('one', 'manager'), task('two', 'manager')]
    expect(mapScripts(agents, [...agents, ...scripts]).get('manager')).toEqual(scripts)
    const { cells, rows } = placed(agents, 760)
    expect(rows).toBe(4)
    expect(reading(cells).map((c) => c.node.id)).toEqual([
      'director',
      'manager',
      'first',
      'second',
      'more'
    ])
    expect(cells.find((c) => c.node === more)?.branch).toMatchObject({ kind: 'bend', rows: 1 })
  })
})
