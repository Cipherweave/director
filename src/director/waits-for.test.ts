import { describe, expect, it } from 'vitest'
import { shownMark } from '../shared/agent-map/layers'
import { mapBoard } from './board'
import type { MapCheck } from '../shared/agent-map/types'
import { withWaits } from './waits-for'
import { windowBoard } from './window-view'
import type { Board, Chat, View } from './shared'

const node = (id: string, parent: string | null, extra: object = {}) =>
  ({
    id,
    parent,
    name: id,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: 'Ready',
    start: 0,
    depth: 1,
    messages: [],
    ...extra
  }) as unknown as Chat
const command = (name: string, text = '', extra: object = {}) =>
  node(name, 'M', {
    helper: 'Process',
    state: 'Working',
    start: Date.now(),
    command: text,
    ...extra
  })
const row = (waits?: string, extra: object = {}) =>
  ({ id: `${waits}`, text: 'a row', state: 'doing', revision: 0, waits, ...extra }) as MapCheck

/** What the map says of the manager M, whose dot is full only while it works. The map is drawn in
 *  the window, which gets the messages of the open agent only: here another one is open. */
function says(m: object, others: Chat[] = [], checks: MapCheck[] = []) {
  const board = {
    run: 'r',
    nodes: [node('D', null), node('M', 'D', { kept: true, ...m }), ...others],
    areas: [{ id: 'a', name: 'One', manager: 'M', checks }]
  } as unknown as Board
  const seen = windowBoard({ board, selected: 'D' } as View) as Board
  const n = mapBoard(seen, Date.now()).nodes.find((x) => x.id === 'M')!
  return [shownMark(n), n.waits, n.waitsFor]
}
const running = (text: string, commandText: string, age = 20000) => ({
  state: 'Working',
  messages: [
    { from: 'M', text, tool: true, command: commandText, result: 'running', at: Date.now() - age }
  ]
})

describe('an agent that waits looks different from one that works, and says why', () => {
  it('for memory, before it can start', () => {
    const line = 'Waiting for room, 1 of 2. Not enough free memory for another agent.'
    const task = { waits: { for: 'room', since: 1 } }
    expect(says({ line, task, outgoing: { text: 'x', from: 'D' } })).toEqual([
      'idle',
      'Waits for memory',
      line
    ])
  })
  it('for the memory of its heavy step, since when, also with the command open just now', () => {
    const since = new Date(2026, 11, 30, 12, 31).getTime()
    const step = { name: 'npm test', waiting: true, since }
    const said = [
      'idle',
      'Waits for memory',
      expect.stringMatching(/^Waits for free memory: npm test, since 12:31/)
    ]
    const now = running('Run the tests', 'director heavy -- npm test', 100)
    expect(says({ step, ...now })).toEqual(said)
    expect(says({ step })).toEqual(said)
    expect(says({ step, ...running('Run the tests', 'director heavy -- npm test') })).toEqual(said)
    // It works on something else meanwhile.
    expect(says({ step, ...running('Read a.ts', 'cat a.ts') })[0]).toBe('working')
  })
  it('in a command that only waits, not in one that works or has just begun', () => {
    const wait = 'until test -e done; do sleep 5; done'
    expect(says(running('Run a command', wait)).slice(0, 2)).toEqual([
      'idle',
      'Waits for its command'
    ])
    expect(says(running('Run a command', wait, 3000))[0]).toBe('working')
    expect(says(running('Run the tests', 'npx vitest run'))[0]).toBe('working')
    // The words of a title decide nothing while it works: "once" is no wait.
    expect(says(running('Run the tests once more', 'npx vitest run'))[0]).toBe('working')
  })
  it('on the page of all agents too, which draws the board itself', () => {
    const board = {
      nodes: [node('D', null), node('M', 'D', { kept: true }), command('Loader', 'pytest a')],
      areas: []
    } as unknown as Board
    const [m, d] = withWaits(board, [board.nodes[1], board.nodes[0]])
    expect([shownMark(m), m.waits]).toEqual(['idle', 'Waits for its test'])
    expect(d).toBe(board.nodes[0])
  })
  it('in a command that waits though another beside it is over, not while another works', () => {
    const tool = (command: string, result: string) => ({
      ...running('Run', command).messages[0],
      result
    })
    const both = (result: string) => ({
      state: 'Working',
      messages: [tool('sleep 600', 'running'), tool('cat a.ts', result)]
    })
    expect(says(both('done')).slice(0, 2)).toEqual(['idle', 'Waits for its command'])
    expect(says(both('running'))[0]).toBe('working')
  })
  it('for its own test, or for its helpers', () => {
    expect(says({}, [command('Loader', 'pytest a')]).slice(1)).toEqual([
      'Waits for its test',
      'Waits for its own command: Loader'
    ])
    const helper = (id: string) => node(id, 'M', { state: 'Working' })
    expect(says({}, [helper('Numbers')])[1]).toBe('Waits for Numbers')
    expect(says({}, [helper('Numbers'), helper('Page')]).slice(1)).toEqual([
      'Waits for helpers',
      'Waits for Numbers, Page'
    ])
  })
  it('for a word, when all it is on waits', () => {
    expect(says({}, [], [row('Director: go for the install')]).slice(0, 2)).toEqual([
      'idle',
      'Waits for Director'
    ])
    expect(says({}, [], [row('Owner: approval of the price')])[1]).toBe('Waits for you')
    expect(says({}, [], [row('Director: go'), row()])[1]).toBeUndefined()
    // A row never says only that it waits.
    expect(says({}, [], [row('until 18:30')])[1]).toMatch(/^Waits until 0?6:30.PM$/)
    expect(says({}, [], [row('program: the nightly numbers')])[1]).toBe('Waits for its command')
    expect(says({}, [], [row('new colours')])[1]).toBe('Waits: new colours')
    expect(says({}, [], [row('the next reading of the great clock')])[1]).toBe(
      'Waits: the next reading of…'
    )
    expect(says({}, [command('Look every minute', 'sleep 60')])[1]).toBe('Waits for its command')
  })
  it('says nothing of the kind while it works, rests, asks or is paused', () => {
    const rows = [row('Director: go')]
    expect(says({ state: 'Working' }, [], rows).slice(0, 2)).toEqual(['working', undefined])
    expect(says({})).toEqual(['idle', undefined, undefined])
    expect(says({ state: 'Waiting for you', question: true }, [], rows)[1]).toBeUndefined()
    expect(says({ state: 'Paused', held: true }, [], rows).slice(0, 2)).toEqual([
      'paused',
      undefined
    ])
  })
})
