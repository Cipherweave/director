// @vitest-environment happy-dom
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Rows } from '../../design/agent-map/Rows'

type Node = { id: string; parent: string | null; retired?: boolean }
const prepareRows = (nodes: Node[]) => {
  // Onto the node itself: a copy would lose what counts the looks below.
  const all = nodes.map((n) =>
    Object.assign(n, { name: n.id, agent: 'claude', state: 'Idle', steps: [] })
  )
  const element = createElement(Rows, {
    nodes: all,
    scripts: new Map(),
    selected: '',
    now: 0
  } as unknown as Parameters<typeof Rows>[0])
  return () => renderToString(element)
}
const draw = (nodes: Node[]) => {
  const html = prepareRows(nodes)()
  return { has: (id: string) => html.includes(`data-row="${id}"`) }
}
it('an agent that is going stays while somebody under it works', () => {
  const map = draw([
    { id: 'top', parent: null },
    { id: 'gone', parent: 'top', retired: true },
    { id: 'under-gone', parent: 'gone', retired: true },
    { id: 'waits', parent: 'top', retired: true },
    { id: 'works', parent: 'waits' }
  ])
  expect(['top', 'gone', 'under-gone', 'waits', 'works'].map(map.has)).toEqual([
    true,
    false,
    false,
    true,
    true
  ])
})
it('takes no longer for many that go, in whatever order they hang together', () => {
  // Counted, not timed: how often the picture looks at an agent.
  const looks = (size: number, parent: (i: number) => string) => {
    let count = 0
    const counted = (n: Node) =>
      Object.defineProperties({} as Node, {
        id: { enumerable: true, get: () => (count++, n.id) },
        parent: { enumerable: true, get: () => (count++, n.parent) },
        retired: { enumerable: true, get: () => (count++, n.retired) }
      })
    const nodes = [counted({ id: 'top', parent: null })]
    for (let i = 0; i < size; i++) {
      nodes.push(counted({ id: `n${i}`, parent: parent(i), retired: true }))
    }
    prepareRows(nodes)()
    return count
  }
  for (const parent of [(_i: number) => 'top', (i: number) => (i < 100 ? 'top' : `n${i - 100}`)]) {
    expect(looks(2000, parent)).toBeLessThan(2.1 * looks(1000, parent))
  }
})
