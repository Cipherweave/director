// @vitest-environment happy-dom
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Rows } from '../../design/agent-map/Rows'

type Node = { id: string; parent: string | null; retired?: boolean }
const draw = (nodes: Node[]) => {
  const all = nodes.map((n) => ({ name: n.id, agent: 'claude', state: 'Idle', steps: [], ...n }))
  const at = performance.now()
  const html = renderToString(
    createElement(Rows, { nodes: all, selected: '', now: 0 } as unknown as Parameters<
      typeof Rows
    >[0])
  )
  return { ms: performance.now() - at, has: (id: string) => html.includes(`data-row="${id}"`) }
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
  const many = Array.from({ length: 12000 }, (_, i) => ({ id: `n${i}`, retired: true }))
  const top = { id: 'top', parent: null }
  expect(draw([top, ...many.map((n) => ({ ...n, parent: 'top' }))]).ms).toBeLessThan(1500)
  expect(
    draw([top, ...many.map((n, i) => ({ ...n, parent: i < 100 ? 'top' : `n${i - 100}` }))]).ms
  ).toBeLessThan(1500)
})
