import { beforeEach, describe, expect, it } from 'vitest'
import type { KeeperLine, KeeperList } from '../shared/agent-map/keeper'
import { shownMark, stepWords } from '../shared/agent-map/layers'
import { mapBoard } from './board'
import { callerMark, showSteps } from './heavy-owner'
import { phoneView } from './phone-view'
import { saveBoard, type Chat, type View } from './shared'
import { teamList } from './team'
import { chat, world } from './team-world'

let now = 5e12
let list: KeeperList | undefined
beforeEach(() => {
  now += 60000
  list = undefined
})
const row = (id: string, token: string, more: Partial<KeeperLine> = {}): KeeperLine => ({
  id,
  kind: 'build',
  alive: true,
  checked: true,
  name: 'npm test',
  state: 'running',
  owner: callerMark(token)[0],
  ...more
})
const helper = (id: string, more: Partial<Chat> = {}) =>
  chat(id, 'd', { line: 'Ready', callers: callerMark(id), completedTurn: true, end: 1, ...more })
const look = (nodes: Chat[], at = now) => showSteps(nodes, at, list)
const showList = (rows: KeeperLine[]) => {
  list = { at: now, free: {}, total: {}, rows }
}

describe('a heavy step nobody waits for', () => {
  it('reads "Test running" everywhere while its agent rests, and goes when it ends', () => {
    const n = helper('Water')
    const { board, d } = world(n)
    const view = { board, roles: {} } as unknown as View
    showList([row('1', 'Water')])
    expect(look(board.nodes)).toBe(true)
    expect(look(board.nodes)).toBe(false)
    expect([stepWords(n)?.state, shownMark(n)]).toEqual(['Test running', 'working'])
    const line = 'Test running: npm test'
    expect(mapBoard(board, now).nodes.find((x) => x.id === n.id)?.line).toBe(line)
    expect(phoneView(view).team.find((x) => x.id === n.id)).toMatchObject({ line, mark: 'working' })
    expect(teamList(board, d)).toMatchObject([{ state: 'test running', doing: line }])
    showList([])
    expect(look(board.nodes, now + 2000)).toBe(true)
    expect(n.step).toBeUndefined()
    expect(teamList(board, d)).toMatchObject([{ state: 'at prompt', doing: 'Ready' }])
  })
  it('is no running test while it waits for memory', () => {
    const n = helper('Water')
    const { board, d } = world(n)
    showList([row('2', 'Water', { state: 'waiting', short: 'memory', since: now })])
    look(board.nodes)
    expect([stepWords(n)?.state, shownMark(n)]).toEqual(['Queued', 'idle'])
    expect(teamList(board, d)).toMatchObject([
      {
        state: 'queued',
        doing: expect.stringMatching(/^npm test: Waiting for free memory, since /)
      }
    ])
  })
  it('changes no word of an agent that works, is paused or asks', () => {
    for (const more of [
      { state: 'Working' },
      { state: 'Paused' },
      { state: 'Waiting for you' }
    ] as const) {
      const n = helper('Water', more)
      showList([row('3', 'Water')])
      look([n])
      expect(n.step).toBeTruthy()
      expect(stepWords(n)).toBeUndefined()
    }
  })
  it('gives way to trouble, on the phone too', () => {
    const line = 'You reached your usage limit'
    const n = helper('Water', { trouble: line, line })
    const { board } = world(n)
    const phone = () =>
      phoneView({ board, roles: {} } as unknown as View).team.find((x) => x.id === n.id)
    const before = phone()
    showList([row('10', 'Water')])
    look(board.nodes)
    expect(n.step).toBeTruthy()
    expect(phone()).toEqual(before)
    expect([stepWords(n), shownMark(n)]).toEqual([undefined, 'idle'])
  })
  it('belongs to one of two agents in the same folder, and an unknown one to nobody', () => {
    const [a, b] = [helper('Water'), helper('Roses')]
    showList([row('4', 'Roses'), row('5', 'gone'), row('6', '')])
    look([a, b])
    expect([a.step, b.step]).toEqual([undefined, { name: 'npm test', waiting: false }])
  })
  it('clears a running step as soon as the reader loses its list', () => {
    const n = helper('Water')
    showList([row('8', 'Water')])
    look([n])
    list = undefined
    look([n])
    expect(n.step).toBeUndefined()
  })
  it('is known again after the app was closed and opened', () => {
    const { board } = world(helper('Water'))
    showList([row('9', 'Water')])
    look(board.nodes)
    const [, n] = JSON.parse(JSON.stringify(saveBoard(board))).nodes as Chat[]
    expect(n.step).toBeUndefined()
    look([n])
    expect(n.step).toEqual({ name: 'npm test', waiting: false })
  })
})
