import { beforeEach, describe, expect, it } from 'vitest'
import { noteHeavy } from '../main/memory/heavy-steps'
import { shownMark, stepWords } from '../shared/agent-map/layers'
import { mapBoard } from './board'
import { callerMark, showSteps } from './heavy-owner'
import { phoneView } from './phone-view'
import { saveBoard, type Chat, type View } from './shared'
import { atPrompt } from './task'
import { teamList } from './team'
import { chat, world } from './team-world'

let now = 5e12
beforeEach(() => {
  now += 60000
})
const row = (id: string, token: string, more = {}) => ({
  id,
  pid: 7,
  name: 'npm test',
  project: '/garden',
  waiting: false,
  owner: callerMark(token)[0],
  ...more
})
const helper = (id: string, more: Partial<Chat> = {}) =>
  chat(id, 'd', { line: 'Ready', callers: callerMark(id), completedTurn: true, end: 1, ...more })
const look = (nodes: Chat[], at = now) => showSteps(nodes, at)

describe('a heavy step nobody waits for', () => {
  it('reads "Test running" everywhere while its agent rests, and goes when it ends', () => {
    const n = helper('Water')
    const { board, d } = world(n)
    const view = { board, roles: {} } as unknown as View
    noteHeavy([row('1', 'Water')], now, 40)
    expect(look(board.nodes)).toBe(true)
    expect(look(board.nodes)).toBe(false)
    expect([stepWords(n)?.state, shownMark(n)]).toEqual(['Test running', 'working'])
    const line = 'Test running: npm test'
    expect(mapBoard(board, now).nodes.find((x) => x.id === n.id)?.line).toBe(line)
    expect(phoneView(view).team.find((x) => x.id === n.id)).toMatchObject({ line, mark: 'working' })
    expect(teamList(board, d)).toMatchObject([{ state: 'test running', doing: line }])
    expect(atPrompt(view, n, now)).toBeUndefined()
    noteHeavy([], now + 2000, 40)
    expect(look(board.nodes, now + 2000)).toBe(true)
    expect(n.step).toBeUndefined()
    expect(teamList(board, d)).toMatchObject([{ state: 'at prompt', doing: 'Ready' }])
    expect(atPrompt(view, n, now)).toBe('ask')
  })
  it('is no running test while it waits for its turn', () => {
    const n = helper('Water')
    const { board, d } = world(n)
    noteHeavy([row('2', 'Water', { waiting: true })], now, 40)
    look(board.nodes)
    expect([stepWords(n)?.state, shownMark(n)]).toEqual(['Queued', 'idle'])
    expect(teamList(board, d)).toMatchObject([
      { state: 'queued', doing: 'Waiting for a turn: npm test' }
    ])
  })
  it('changes no word of an agent that works, is paused or asks', () => {
    for (const more of [
      { state: 'Working' },
      { state: 'Paused' },
      { state: 'Waiting for you' }
    ] as const) {
      const n = helper('Water', more)
      noteHeavy([row('3', 'Water')], now, 40)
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
    noteHeavy([row('10', 'Water')], now, 40)
    look(board.nodes)
    expect(n.step).toBeTruthy()
    expect(phone()).toEqual(before)
    expect([stepWords(n), shownMark(n)]).toEqual([undefined, 'idle'])
  })
  it('belongs to one of two agents in the same folder, and an unknown one to nobody', () => {
    const [a, b] = [helper('Water'), helper('Roses')]
    noteHeavy([row('4', 'Roses'), row('5', 'gone'), row('6', '')], now, 40)
    look([a, b])
    expect([a.step, b.step]).toEqual([undefined, { name: 'npm test', waiting: false }])
  })
  it('stays unknown with a host from before', () => {
    const n = helper('Water')
    noteHeavy([{ pid: 7, project: '/garden', waiting: false }], now, 40)
    expect(look([n])).toBe(false)
  })
  it('is not switched off and on by a host with a queue of its own', () => {
    const n = helper('Water')
    noteHeavy([row('7', 'Water')], now, 40)
    noteHeavy([], now + 500, 41)
    look([n], now + 500)
    expect(n.step).toBeTruthy()
  })
  it('ends with the last word of its host, however that ended', () => {
    const n = helper('Water')
    noteHeavy([row('8', 'Water')], now, 40)
    look([n])
    look([n], now + 12000)
    expect(n.step).toBeUndefined()
  })
  it('is known again after the app was closed and opened', () => {
    const { board } = world(helper('Water'))
    noteHeavy([row('9', 'Water')], now, 40)
    look(board.nodes)
    const [, n] = JSON.parse(JSON.stringify(saveBoard(board))).nodes as Chat[]
    expect(n.step).toBeUndefined()
    look([n])
    expect(n.step).toEqual({ name: 'npm test', waiting: false })
  })
})
