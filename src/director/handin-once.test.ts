import { describe, expect, it } from 'vitest'
import { keepAnswer, keepHandedIn } from './answer'
import { teamNote } from './team-note'
import { pendingFor } from './wake-idle'
import type { Chat } from './shared'
import { chat, t0, world } from './team-world'

// The order of a real run: `worker-done` in the middle of a turn, its closing words seconds later.
const helper = (more: Partial<Chat> = {}) =>
  chat('Ana', 'd', { state: 'Working', task: { state: 'handed in', at: t0 }, ...more })
const HANDIN = 'Read packing.csv, the only file.'
const CLOSING = 'The total is 9 boxes.'
const lines = (text: string | undefined, has: string) => text?.split(has).length ?? 1

describe('one finish of one helper is one note', () => {
  it('the hand-in waits for the closing words of its turn, then both are told once', () => {
    const c = helper()
    const w = world(c)
    w.read(t0 - 1000)
    keepHandedIn(c, HANDIN, t0)
    expect(w.read(t0 + 1000) ?? '').not.toContain('Ana')
    keepAnswer(c, CLOSING, t0 + 4000)
    // The words are stored a moment before the turn is shown as over.
    expect(w.read(t0 + 4000) ?? '').not.toContain('Ana')
    c.state = 'Done'
    const note = w.read(t0 + 5000)!
    expect(note).toContain(HANDIN)
    expect(note).toContain(CLOSING)
    expect(w.note(t0 + 60000)).toBeUndefined()
  })
  it('an idle parent is woken once, when the turn is over', () => {
    const c = helper()
    const w = world(c)
    w.read(t0 - 1000)
    keepHandedIn(c, HANDIN, t0)
    let woken = 0
    for (let now = t0; now <= t0 + 60000; now += 1000) {
      if (now === t0 + 4000) {
        keepAnswer(c, CLOSING, now)
        c.state = 'Done'
      }
      const pending = pendingFor(w.board, w.d, now)
      if (pending) {
        woken++
        pending.sent(now)
      }
    }
    expect(woken).toBe(1)
  })
  it('one that goes on working is told all the same, and its later answer too', () => {
    const c = helper()
    const w = world(c)
    keepHandedIn(c, HANDIN, t0)
    expect(w.read(t0 + 5000) ?? '').not.toContain(HANDIN)
    expect(lines(w.read(t0 + 6000), HANDIN)).toBe(2)
    keepAnswer(c, CLOSING, t0 + 90000)
    c.state = 'Done'
    const later = w.read(t0 + 100000)!
    expect(later).toContain(CLOSING)
    expect(later).not.toContain(HANDIN)
  })
  it('a clock that stepped back does not hold it', () => {
    const c = helper()
    const w = world(c)
    keepHandedIn(c, HANDIN, t0)
    expect(w.note(t0 - 3600000)).toContain(HANDIN)
  })
  it.each([
    ['closed', { state: 'Done', archived: true }],
    ['its program stopped', { state: 'Failed' }],
    ['it asks', { question: true, askedAt: t0 }],
    ['something happened to it', { event: { text: 'stopped early.', at: t0 } }]
  ] as [string, Partial<Chat>][])('nothing is held back when %s', (_, more) => {
    const c = helper()
    const w = world(c)
    keepHandedIn(c, HANDIN, t0)
    Object.assign(c, more)
    expect(teamNote(w.board, w.d, t0 + 1000)?.text).toContain(HANDIN)
  })
  it.each(['Stopped', 'Failed', 'Paused'] as const)(
    'held, then closed as %s: still told, once',
    (state) => {
      const c = helper()
      const w = world(c)
      w.read(t0 - 1000)
      keepHandedIn(c, HANDIN, t0)
      let told = w.read(t0 + 1000) ?? ''
      // What `worker-stop` leaves behind.
      Object.assign(c, { archived: true, state })
      for (let now = t0 + 3000; now <= t0 + 30000; now += 1000) {
        told += w.read(now) ?? ''
      }
      expect(lines(told, HANDIN)).toBe(2)
    }
  )
  it('one stopped long ago whose words were read does not come back', () => {
    const c = helper({ state: 'Stopped', archived: true })
    const w = world(c)
    keepHandedIn(c, HANDIN, t0)
    c.result!.seen = ['d']
    expect(w.note(t0 + 60000) ?? '').not.toContain('Ana')
  })
})
