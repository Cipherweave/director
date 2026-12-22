// Every answer wakes the parent in seconds, whatever still runs under the child, and none is left out.
import { expect, it } from 'vitest'
import { keepAnswer } from './answer'
import { PERSON } from './handover-data'
import { teamOne } from './team'
import { check } from './receipts'
import { teamNote } from './team-note'
import { turnHooks } from './turn-hooks'
import { pendingFor } from './wake-idle'
import { chat, manager, MIN, t0, world } from './team-world'
import type { Hook } from './program-events'

const SOON = t0 + 10000
const helper = (parent = 'Computer') => chat('Cleaner', parent, { state: 'Working' })
const command = (parent = 'Computer') =>
  chat('build', parent, { helper: 'Process', observed: parent, state: 'Working' })
const times = (text: string, words: string) => text.split(words).length - 1

function busy() {
  const m = manager('Computer')
  const w = world(m, helper(), command())
  w.read(t0)
  return { m, w }
}

it('a manager answers while a helper works and a command runs: woken within seconds', () => {
  const { m, w } = busy()
  keepAnswer(m, 'The disk has 90 GB free now.', t0)
  const text = pendingFor(w.board, w.d, SOON)!.text
  expect(text).toContain('Computer answered just now: “The disk has 90 GB free now.”')
  expect(text).toContain('Helpers: 1 working.')
})

it('two answers before the parent reads: both, oldest first, once each', () => {
  const { m, w } = busy()
  keepAnswer(m, 'First: the disk is read.', t0)
  keepAnswer(m, 'Second: the disk is cleaned.', t0 + 35000)
  const pending = pendingFor(w.board, w.d, t0 + 45000)!
  expect(times(pending.text, 'First: the disk is read.')).toBe(1)
  expect(times(pending.text, 'Second: the disk is cleaned.')).toBe(1)
  expect(pending.text.indexOf('First:')).toBeLessThan(pending.text.indexOf('Second:'))
  pending.sent(t0 + 45000)
  expect(pendingFor(w.board, w.d, t0 + MIN)).toBeUndefined()
})

it('two answers close together while a helper works and a command runs: one note, once each', () => {
  const { m, w } = busy()
  keepAnswer(m, 'One: the logs are gone.', t0)
  keepAnswer(m, 'Two: the cache is gone.', t0 + 2000)
  const pending = pendingFor(w.board, w.d, t0 + 9000)!
  expect(times(pending.text, 'One: the logs are gone.')).toBe(1)
  expect(times(pending.text, 'Two: the cache is gone.')).toBe(1)
  expect(pending.text.indexOf('One:')).toBeLessThan(pending.text.indexOf('Two:'))
  pending.sent(t0 + 9000)
  expect(pendingFor(w.board, w.d, t0 + MIN)).toBeUndefined()
})

it('an answer after one that was handed over but not yet shown comes alone', async () => {
  const { m, w } = busy()
  keepAnswer(m, 'First: the disk is read.', t0)
  pendingFor(w.board, w.d, SOON)!.sent(SOON)
  keepAnswer(m, 'Second: the disk is cleaned.', t0 + 20000)
  const pending = pendingFor(w.board, w.d, t0 + 30000)!
  expect(pending.text).not.toContain('First:')
  expect(pending.text).toContain('Second:')
  pending.sent(t0 + 30000)
  // Both shown by the chat: both read, neither comes again.
  await check(w.board, w.d, __filename, t0 + MIN)
  w.d.owed!.forEach((o) => (o.lines = []))
  await check(w.board, w.d, __filename, t0 + MIN)
  expect(pendingFor(w.board, w.d, t0 + 30 * MIN)).toBeUndefined()
  expect(teamNote(w.board, w.d, t0 + 30 * MIN)?.text ?? '').not.toMatch(/First:|Second:/)
})

it('a parent in the middle of a turn gets both at its next step', () => {
  const { m, w } = busy()
  w.d.state = 'Working'
  keepAnswer(m, 'First: the disk is read.', t0)
  keepAnswer(m, 'Second: the disk is cleaned.', t0 + 1000)
  const f = { hook_event_name: 'PostToolUse', delivered: (cb) => cb(true) } as Hook
  const hooks = turnHooks(w.board, w.d)
  const said = hooks.step(f)!
  expect(said).toContain('First:')
  expect(said).toContain('Second:')
  expect(hooks.step(f) ?? '').not.toMatch(/First:|Second:/)
})

it('both are still told after the app closed and opened again', () => {
  const { m, w } = busy()
  keepAnswer(m, 'First: the disk is read.', t0)
  keepAnswer(m, 'Second: the disk is cleaned.', t0 + 1000)
  const saved: typeof w.board = JSON.parse(JSON.stringify(w.board))
  const text = pendingFor(saved, saved.nodes[0], SOON)!.text
  expect(text).toContain('First:')
  expect(text).toContain('Second:')
})

it('a helper with helpers is woken by its own helper the same way', () => {
  const lead = chat('lead', 'd')
  const sub = chat('sub', 'lead')
  const w = world(lead, sub, chat('leaf', 'sub', { state: 'Working' }))
  keepAnswer(sub, 'The first half is sorted.', t0)
  expect(pendingFor(w.board, lead, SOON)!.text).toContain('The first half is sorted.')
})

it('nothing goes round: a parent’s own answer goes up only, never back down', () => {
  const { m, w } = busy()
  keepAnswer(m, 'The disk is read.', t0)
  pendingFor(w.board, w.d, SOON)!.sent(SOON)
  keepAnswer(w.d, 'I have read it.', SOON)
  expect(pendingFor(w.board, m, t0 + MIN)).toBeUndefined()
  expect(pendingFor(w.board, w.d, t0 + MIN)).toBeUndefined()
})

it('an answer to the person wakes nobody', () => {
  const { m, w } = busy()
  m.messages.push({ from: PERSON, text: 'How much is free?', at: t0 } as never)
  keepAnswer(m, 'There are 90 GB free.', t0 + 1000)
  expect(pendingFor(w.board, w.d, SOON)).toBeUndefined()
  keepAnswer(m, 'And 3 GB more since.', t0 + 2000)
  expect(pendingFor(w.board, w.d, t0 + MIN)).toBeUndefined()
})

it('the earlier answer can be read in full beside the newest', async () => {
  const { m, w } = busy()
  keepAnswer(m, 'First: the disk is read.', t0)
  keepAnswer(m, 'Second: the disk is cleaned.', t0 + 5000)
  const one = await teamOne(w.board, w.d, 'Computer', '/x')
  expect(one.earlier?.map((a) => a.answer)).toEqual(['First: the disk is read.'])
  expect(one.result?.answer).toBe('Second: the disk is cleaned.')
  expect(pendingFor(w.board, w.d, t0 + MIN)).toBeUndefined()
})
