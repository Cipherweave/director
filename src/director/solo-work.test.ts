import { expect, it } from 'vitest'
import { soloWork } from './solo-work'
import { track } from './worktime'
import { saveBoard, type Board, type Chat } from './shared'
import { newsForHook } from './news'

const minute = 60000
const ALONE =
  'Alone 20 min, 10 open items. Start a helper now for each independent item: worker-start --item "words".'
function setup() {
  const node = (id: string, parent: string | null, extra: Partial<Chat> = {}) =>
    ({ id, name: id, parent, state: 'Idle', messages: [], agent: 'claude', ...extra }) as Chat
  const d = node('Director', null)
  const m = node('Garden', d.id, { kept: true, state: 'Working' })
  const board = {
    run: 'r',
    nodes: [d, m],
    areas: [
      {
        id: 'a',
        name: 'Garden',
        manager: m.id,
        checks: Array.from({ length: 10 }, (_, i) => ({
          id: String(i),
          text: `Item ${i}`,
          state: 'open',
          revision: 1
        }))
      }
    ]
  } as Board
  const watch = soloWork(board, () => {})
  const tick = (at: number) => {
    track(board.nodes, at)
    watch(at)
  }
  return { node, d, m, board, tick }
}

it('reports measured solo work once per interval, without adding a prompt, and survives failed delivery', () => {
  const { d, m, board, tick } = setup()
  tick(1)
  tick(20 * minute)
  expect(m.news).toBeUndefined()
  tick(20 * minute + 1)
  tick(20 * minute + 2)
  expect(m.news).toEqual([ALONE])
  expect(d.news).toEqual([`Garden: ${ALONE}`])
  expect([m.queued, d.queued, m.outgoing, d.outgoing]).toEqual([
    undefined,
    undefined,
    undefined,
    undefined
  ])
  const saved = JSON.parse(JSON.stringify(saveBoard(board))).nodes[1]
  let receipt: (sent: boolean) => void = () => {}
  const take = () =>
    newsForHook(
      saved,
      () => {},
      (done) => {
        receipt = done
      }
    )
  expect(take()).toContain(ALONE)
  receipt(false)
  expect(saved.news).toHaveLength(1)
  expect(take()).toContain(ALONE)
  receipt(true)
  expect(saved.news).toBeUndefined()
})

it('counts working time across turns and excludes idle time', () => {
  const { m, tick } = setup()
  tick(1)
  m.state = 'Idle'
  tick(10 * minute + 1)
  tick(130 * minute + 1)
  expect(m.news).toBeUndefined()
  m.state = 'Working'
  tick(130 * minute + 1)
  tick(140 * minute + 1)
  expect(m.news).toEqual([ALONE])
})

it('a queued helper resets solo work; completed helpers do not hide later solo work', () => {
  const { m, board, node, tick } = setup()
  tick(1)
  tick(10 * minute + 1)
  const helper = node('Beds', m.id, {
    state: 'Starting',
    task: { state: 'open', at: 1, waits: { for: 'room', since: 1 } }
  })
  board.nodes.push(helper)
  tick(11 * minute + 1)
  tick(40 * minute + 1)
  expect(m.news).toBeUndefined()
  helper.state = 'Done'
  helper.task!.state = 'handed in'
  tick(40 * minute + 1)
  tick(60 * minute + 1)
  expect(m.news).toEqual([ALONE])
})

it('small remaining work and a new app run do not inherit an old solo interval', () => {
  const { m, board, tick } = setup()
  tick(1)
  tick(19 * minute + 1)
  soloWork(board, () => {})(100 * minute + 1)
  expect(m.news).toBeUndefined()
  board.areas[0].checks.splice(1)
  tick(120 * minute + 1)
  expect(m.news).toBeUndefined()
})
