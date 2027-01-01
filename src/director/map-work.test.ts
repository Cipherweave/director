// @vitest-environment happy-dom
// What stands on a row of the map: the circle in front and the words on the right.
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Rows } from '../../design/agent-map/Rows'
import { mapBoard } from './board'
import type { Board } from './shared'

const NOW = 10_000_000
/** The drawn row of a manager, for 65 seconds in this turn if it works. */
function drawn(extra: object, waits?: string) {
  const node = (id: string, parent: string | null, more: object = {}) => ({
    ...{ id, parent, name: id, agent: 'claude', model: '', state: 'Idle', line: 'Ready' },
    ...{ start: 0, depth: 1, messages: [], steps: [], worked: 0, ...more }
  })
  const check = { id: 'c', text: 'a row', state: 'doing', revision: 0, waits, waitsBy: 'M' }
  const board = {
    run: 'r',
    nodes: [node('D', null), node('M', 'D', { kept: true, ...extra })],
    areas: [{ id: 'a', name: 'One', manager: 'M', checks: waits ? [check] : [] }]
  } as unknown as Board
  const html = renderToString(
    createElement(Rows, {
      nodes: mapBoard(board, NOW).nodes,
      scripts: new Map(),
      selected: '',
      now: NOW
    } as unknown as Parameters<typeof Rows>[0])
  )
  const mine = html.slice(html.indexOf('data-row="M"'))
  return [
    /class="map-mark" data-mark="(\w+)"/.exec(mine)?.[1],
    /class="map-time"[^>]*>([^<]*)/.exec(mine)?.[1]
  ]
}
const works = { state: 'Working', line: 'Write packlist.py', workingSince: NOW - 65_000 }
const inbox = { checklistInbox: { pending: [{ id: 1 }], next: 2 } }

it('is a full circle with the time for whoever works, with every kind of wait', () => {
  const plain = drawn(works)
  expect(plain).toEqual(['working', expect.stringMatching(/^1m/)])
  const memory = { step: { name: 'npm test', waiting: true, since: 1 } }
  const command = { text: 'Wait', at: NOW - 60_000, waits: true }
  expect(drawn({ ...works, ...inbox })).toEqual(plain)
  expect(drawn({ ...works, unfinished: true }, 'new colours')).toEqual(plain)
  expect(drawn({ ...works, ...memory })).toEqual(plain)
  expect(drawn({ ...works, waitStep: command })).toEqual(plain)
  for (const wait of ['Owner: may it go?', 'Director: go', 'until 18:30', 'program: numbers']) {
    expect(drawn(works, wait)).toEqual(plain)
  }
})
it('is an empty circle with the reason as soon as it rests', () => {
  expect(drawn(inbox)).toEqual(['idle', '1 message without a row'])
  expect(drawn({}, 'Owner: may it go?')).toEqual(['idle', 'Asks you'])
  expect(drawn({}, 'Director: go')).toEqual(['idle', 'Waits for Director'])
})
