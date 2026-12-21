import { describe, expect, it } from 'vitest'
import { freeBy, freeFor, freeIn, held, workKey } from './free-work'
import { board } from './free-work-fixture'
import type { Board } from './shared'

const texts = (b: Board) => freeIn(b).map((f) => f.item.text)
const m = (b: Board) => b.nodes.find((n) => n.id === 'm')!
const d = (b: Board) => b.nodes.find((n) => n.id === 'd')!

describe('what is free', () => {
  it('open items nobody works on', () => {
    expect(texts(board([{}, {}]))).toEqual(['Item a', 'Item b'])
  })
  it('not done, ready, or the program’s own todo', () => {
    const b = board([{ state: 'done' }, { ready: true }, { id: 'todos-1' }, {}])
    expect(texts(b)).toEqual(['Item d'])
  })
  it('not while a helper works on it, or waits for a command of its own', () => {
    const b = board(
      [{ given: ['h1'] }, { given: ['h2'] }, { given: ['h3'] }],
      [
        { id: 'h1', parent: 'm', state: 'Working' },
        { id: 'h2', parent: 'm', state: 'Idle' },
        { id: 'h3', parent: 'm', state: 'Idle' },
        { id: 'c3', parent: 'h3', helper: 'Process', state: 'Working', start: Date.now() }
      ]
    )
    expect(texts(b)).toEqual(['Item b'])
  })
  it('a helper that stopped gives its item back; one that was closed too', () => {
    const b = board(
      [{ given: ['h1'], state: 'doing' }, { given: ['h2'], state: 'doing' }],
      [{ id: 'h1', parent: 'm', state: 'Idle' }, { id: 'h2', parent: 'm', archived: true } as never]
    )
    expect(texts(b)).toEqual(['Item a', 'Item b'])
  })
  it('spins while its manager works on it', () => {
    const b = board([{ state: 'doing' }, {}])
    m(b).state = 'Working'
    expect(texts(b)).toEqual(['Item b'])
  })
  it('--waits holds it back; empty words do not', () => {
    const b = board([{ waits: 'Sam: the price' }, { waits: '  ' }, {}])
    expect(texts(b)).toEqual(['Item b', 'Item c'])
  })
})

describe('--after', () => {
  it('holds while the other item is open or worked on, lets go when it is built or done', () => {
    const open = board([{ after: 'item b' }, {}])
    expect(texts(open)).toEqual(['Item b'])
    const doing = board([{ after: 'item b' }, { state: 'doing' }])
    m(doing).state = 'Working'
    expect(texts(doing)).toEqual([])
    expect(texts(board([{ after: 'item b' }, { ready: true }]))).toEqual(['Item a'])
    expect(texts(board([{ after: 'item b' }, { state: 'done' }]))).toEqual(['Item a'])
  })
  it('reaches an item of another section', () => {
    const b = board([{ after: 'Pack the car' }], [], [{ id: 'z', checks: [{ text: 'Pack the car' }] }])
    expect(texts(b)).toEqual(['Pack the car'])
  })
  it('a name that finds nothing, or says two things, holds nothing', () => {
    expect(texts(board([{ after: 'moon base' }, {}]))).toEqual(['Item a', 'Item b'])
    const two = board([{ after: 'tent' }, { text: 'Tent poles' }, { text: 'Tent pegs' }])
    expect(texts(two)).toEqual(['Item a', 'Tent poles', 'Tent pegs'])
  })
  it('a chain waits in order', () => {
    const b = board([{ after: 'Item b' }, { after: 'Item c' }, {}])
    expect(texts(b)).toEqual(['Item c'])
  })
  it('a circle never hides its members for ever', () => {
    const two = board([{ after: 'Item b' }, { after: 'Item a' }])
    expect(texts(two)).toEqual(['Item a', 'Item b'])
    const three = board([{ after: 'Item b' }, { after: 'Item c' }, { after: 'Item a' }])
    expect(texts(three)).toEqual(['Item a', 'Item b', 'Item c'])
    expect(held(three).size).toBe(0)
  })
  it('an item after a circle waits for it; after itself, never', () => {
    const b = board([{ after: 'Item b' }, { after: 'Item a' }, { after: 'Item a' }])
    expect(texts(b)).toEqual(['Item a', 'Item b'])
    expect(texts(board([{ after: 'Item a' }]))).toEqual(['Item a'])
  })
  it('a finished item keeps no hold', () => {
    expect(texts(board([{ state: 'done', after: 'Item b' }, {}]))).toEqual(['Item b'])
  })
})

describe('whom to tell', () => {
  it('two managers, each its own; the Director only what has no manager', () => {
    const b = board(
      [{}],
      [{ id: 'm2', parent: 'd', kept: true, state: 'Idle' }],
      [
        { id: 'b', manager: 'm2', checks: [{ text: 'Food' }, { text: 'Water' }] },
        { id: 'c', checks: [{ text: 'Nobody’s' }] }
      ]
    )
    const by = freeBy(b, b.nodes).map((g) => [g.to.id, g.items.map((c) => c.text)])
    expect(by).toEqual([
      ['d', ['Nobody’s']],
      ['m', ['Item a']],
      ['m2', ['Food', 'Water']]
    ])
  })
  it('a manager that is gone: its section is the Director’s', () => {
    const b = board([{}], [])
    m(b).archived = true
    expect(freeFor(b, d(b)).map((f) => f.item.text)).toEqual(['Item a'])
  })
  it('one key for one list', () => {
    expect(workKey([{ id: 'x' }, { id: 'y' }])).toBe('x,y')
  })
})
