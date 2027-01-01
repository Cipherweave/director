import { describe, expect, it } from 'vitest'
import { shownMark, waitWords } from '../shared/agent-map/layers'
import { mapBoard } from './board'
import type { MapCheck } from '../shared/agent-map/types'
import { phoneView } from './phone-view'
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
  return [shownMark(n), waitWords(n), n.waitsFor]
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
  it('shows a missing check on the waiting chat', () => {
    const note = 'Waiting for a memory check: Windows cannot be asked'
    expect(says({ keeper: { state: 'waiting', note, since: 0, checked: false } })).toEqual([
      'idle',
      'Waits for memory check',
      note
    ])
  })
  it('for the memory of its heavy step, since when: in the hint alone while its turn is open', () => {
    const since = new Date(2026, 11, 30, 12, 31).getTime()
    const step = { name: 'npm test', waiting: true, since }
    const why = expect.stringMatching(/^Waits for free memory: npm test, since 12:31/)
    const said = ['working', undefined, why]
    const now = running('Run the tests', 'director heavy -- npm test', 100)
    expect(says({ step, ...now })).toEqual(said)
    expect(says({ step })).toEqual(['idle', 'Waits for memory', why])
    expect(says({ step, ...running('Run the tests', 'director heavy -- npm test') })).toEqual(said)
    expect(says({ step, ...running('Run the tests', './run-tests') })).toEqual(said)
  })
  it('in a command that only waits: in the hint, not for one that works or has just begun', () => {
    const wait = 'until test -e done; do sleep 5; done'
    expect(says(running('Run a command', wait))).toEqual([
      'working',
      undefined,
      'Waits in a command: Run a command'
    ])
    expect(says(running('Run a command', wait, 3000))[2]).toBeUndefined()
    expect(says(running('Run the tests', 'npx vitest run'))[2]).toBeUndefined()
    // The words of a title decide nothing while it works: "once" is no wait.
    expect(says(running('Run the tests once more', 'npx vitest run'))[2]).toBeUndefined()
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
    expect(says(both('done'))[2]).toBe('Waits in a command: Run')
    expect(says(both('running'))[2]).toBeUndefined()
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

/** Whoever works looks like work, whatever it waits for beside it. An empty ring reads as "offline". */
describe('an agent at work is a full dot with its time, with any wait', () => {
  const wait = 'until test -e done; do sleep 5; done'
  const inbox = { checklistInbox: { pending: [{ id: 1 }], next: 2 } }
  const step = { name: 'npm test', waiting: true, since: 1 }
  const again = { reloadAgain: { times: 1, since: 1 }, reloadWhenFree: 1 }
  const works = { state: 'Working', line: 'Write packlist.py' }
  const kinds: [string, object, MapCheck[]?][] = [
    ['a message without a row', { ...works, ...inbox }],
    ['unfinished tasks', { ...works, unfinished: true }, [row()]],
    ['a row that asks the person', works, [row('Owner: may it be sold?', { waitsBy: 'M' })]],
    ['a row that waits for the Director', works, [row('Director: go')]],
    ['a row that waits for a time', works, [row('until 18:30')]],
    ['a row that waits for a program', works, [row('program: the numbers')]],
    ['a command that waits for memory', { ...works, step }],
    ['a command that only waits', { ...works, ...running('Wait for it', wait) }],
    ['a reload that waits', { ...works, ...again }],
    ['a message on its way in', { outgoing: { text: 'x', from: 'D' }, ...inbox }],
    ['a test that runs on', { step: { name: 'npm test' }, ...inbox }]
  ]
  it.each(kinds)('%s', (_, extra, checks = []) => {
    const m = node('M', 'D', { kept: true, ...extra })
    const board = {
      run: 'r',
      nodes: [node('D', null), m],
      areas: [{ id: 'a', name: 'One', manager: 'M', checks }]
    } as unknown as Board
    const seen = windowBoard({ board, selected: 'D' } as View) as Board
    const n = mapBoard(seen, Date.now()).nodes.find((x) => x.id === 'M')!
    expect([shownMark(n), waitWords(n)]).toEqual(['working', undefined])
    expect(n.line).not.toMatch(/without a row|unfinished/i)
    // The page of all agents and its numbers, and the phone.
    const [listed] = withWaits(seen, [seen.nodes[1]])
    expect([shownMark(listed), waitWords(listed)]).toEqual(['working', undefined])
    const phone = phoneView({ board } as View).team.find((x) => x.id === 'M')!
    expect(phone.mark).toBe('working')
    expect(phone.line).not.toMatch(/without a row|unfinished|^Waits/i)
  })
  it('and says what it waits for as soon as it rests', () => {
    expect(says(inbox).slice(0, 2)).toEqual(['idle', '1 message without a row'])
    expect(says({}, [], [row('Owner: may it be sold?', { waitsBy: 'M' })])[1]).toBe('Asks you')
  })
})
