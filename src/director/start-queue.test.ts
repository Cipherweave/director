import { expect, it, vi } from 'vitest'
import { cancelStart, scheduleCheckedStart, scheduleStart } from './start-queue'
import { rooms } from './room-state'
import type { Chat } from './shared'

function attempt() {
  const n = { id: 'child', agent: 'codex' } as Chat
  const entry = {
    check: vi.fn(async () => ''),
    start: vi.fn(() => ({ watchStart: vi.fn() })),
    failed: vi.fn(),
    update: vi.fn()
  }
  return { n, entry }
}

it('starts an admitted terminal immediately while another opens', () => {
  const first = attempt()
  const second = attempt()
  try {
    scheduleStart(first.n, first.entry)
    scheduleStart(second.n, second.entry)
    expect(first.entry.start).toHaveBeenCalledOnce()
    expect(second.entry.start).toHaveBeenCalledOnce()
    expect(second.entry.check).not.toHaveBeenCalled()
  } finally {
    cancelStart(first.n)
    cancelStart(second.n)
  }
})

it('a refused replacement checks only once and never starts itself', async () => {
  const { n, entry } = attempt()
  entry.check.mockResolvedValueOnce('Not enough free memory.')
  await scheduleCheckedStart(n, entry)
  expect(entry.failed).toHaveBeenCalledWith(new Error('Not enough free memory.'))
  expect(entry.check).toHaveBeenCalledOnce()
  expect(entry.start).not.toHaveBeenCalled()
  expect(n.slot).toBeUndefined()
})

it('closing during a reading cancels a checked start', async () => {
  const { n, entry } = attempt()
  const checked = scheduleCheckedStart(n, entry)
  cancelStart(n)
  await checked
  expect(entry.start).not.toHaveBeenCalled()
  expect(n.slot).toBeUndefined()
})

it('a silent terminal remains open and releases its place on close', async () => {
  vi.useFakeTimers()
  const { n, entry } = attempt()
  try {
    scheduleStart(n, entry)
    const place = n.slot
    await vi.advanceTimersByTimeAsync(240000)
    expect(entry.failed).not.toHaveBeenCalled()
    expect(n.slot).toBe(place)
    const [watch] = entry.start.mock.results
    const [, closed] = watch.value.watchStart.mock.calls[0]
    closed()
    expect(n.slot).toBeUndefined()
    expect(rooms.flying()).toBe(0)
  } finally {
    cancelStart(n)
    vi.useRealTimers()
  }
})

it('an explicit start of a saved assignment preserves it when memory is short', async () => {
  const { n, entry } = attempt()
  const deferred = { text: 'Original assignment', returning: false, files: [] }
  Object.assign(n, { held: true, deferred })
  const reason = 'Not enough free memory. 650 MB available. At least 700 MB needed.'
  entry.check.mockResolvedValueOnce(reason)
  scheduleStart(n, entry)
  n.held = undefined
  await vi.waitFor(() => expect(n.line).toBe(reason))
  expect(n).toMatchObject({ state: 'Paused', held: true, deferred })
  expect(entry.start).not.toHaveBeenCalled()
  expect(entry.check).toHaveBeenCalledOnce()
})
