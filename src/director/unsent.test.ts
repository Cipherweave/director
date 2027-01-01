// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
/** The window loaded anew: nothing of its own memory is left, only what is stored. */
const load = async () => {
  vi.resetModules()
  return import('./unsent')
}
const keep = vi.fn()
beforeEach(() => {
  localStorage.clear()
  keep.mockClear()
  Object.assign(window, { director: { keep } })
})

it('sends typed words to the drive once a second, also while the typing goes on', async () => {
  vi.useFakeTimers()
  try {
    const { keepUnsent } = await load()
    for (let i = 0; i < 30; i++) {
      keepUnsent('one', (now) => `${now}a`)
      vi.advanceTimersByTime(100)
    }
    expect(keep.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(keep.mock.calls.length).toBeLessThanOrEqual(3)
    keepUnsent('one', 'the last words')
    vi.advanceTimersByTime(1000)
    const calls = keep.mock.calls.length
    vi.advanceTimersByTime(60_000)
    // Nothing new is typed: the drive is left alone.
    expect(keep.mock.calls.length).toBe(calls)
  } finally {
    vi.useRealTimers()
  }
})

it('finds words not sent yet again after the window was loaded anew, and forgets sent ones', async () => {
  const first = await load()
  first.keepUnsent('one', 'Half a sentence')
  first.keepUnsent('two', 'Another "one"\nwith a line')
  first.keepUnsent('one', '')
  const next = await load()
  expect([next.unsent('one'), next.unsent('two')]).toEqual(['', 'Another "one"\nwith a line'])
  expect(Object.keys(JSON.parse(localStorage.getItem('director-unsent')!))).toEqual(['two'])
})
it('a box never writes the old words of another one back', async () => {
  const first = await load()
  first.keepUnsent('manager', 'Old job')
  first.keepUnsent('list, Anna', 'Sent soon')
  const { useUnsent } = await load()
  let chat!: ReturnType<typeof useUnsent>, manager!: ReturnType<typeof useUnsent>
  function Both() {
    chat = useUnsent()
    const [Inner] = useState(() => () => {
      manager = useUnsent()
      return manager.unsent('manager')
    })
    return createElement('p', {}, chat.unsent('chat'), ' | ', createElement(Inner))
  }
  const place = document.createElement('div')
  const root = createRoot(place)
  act(() => root.render(createElement(Both)))
  act(() => manager.keep('manager', 'New long job'))
  act(() => manager.keep('list, Anna', ''))
  act(() => chat.keep('chat', (now) => `${now}a`))
  act(() => chat.keep('chat', (now) => `${now}b`))
  expect(place.textContent).toBe('ab | New long job')
  act(() => root.unmount())
  const { unsent } = await load()
  expect(['chat', 'manager', 'list, Anna', 'list, Ben'].map(unsent)).toEqual([
    'ab',
    'New long job',
    '',
    ''
  ])
})
it('starts empty with broken or switched off storage, and goes on', async () => {
  for (const broken of ['{', 'null', '[1]', '{"a":1}']) {
    localStorage.setItem('director-unsent', broken)
    expect((await load()).unsent('a')).toBe('')
  }
  const off = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('full')
  })
  const words = await load()
  words.keepUnsent('one', 'Still here')
  expect(words.unsent('one')).toBe('Still here')
  off.mockRestore()
})
