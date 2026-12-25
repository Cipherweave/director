// A window on another computer says what it waits for, and never that something is empty.
import { createElement } from 'react'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type * as RemoteFile from './Remote'
import type { View } from './shared'

let RemoteState: typeof RemoteFile.RemoteState
beforeAll(async () => {
  vi.stubGlobal('window', { director: {} })
  ;({ RemoteState } = await import('./Remote'))
})
afterAll(() => vi.unstubAllGlobals())

type Remote = NonNullable<View['remote']>
const shows = (more: Partial<Remote>, bare = true) =>
  renderToStaticMarkup(
    createElement(RemoteState, {
      id: 'r',
      bare,
      remote: {
        name: 'Studio PC',
        address: '10.0.0.9',
        state: 'connecting',
        reached: false,
        rights: 'view',
        since: Date.now(),
        ...more
      }
    })
  )
const late = { since: Date.now() - 60000 }

it('says it connects until the first state is there, also when the line itself is open', () => {
  for (const html of [shows({}), shows({ state: 'live', reached: true })]) {
    expect(html).toContain('Connecting to Studio PC')
    expect(html).not.toContain('not started')
    expect(html).not.toContain('Try again')
  }
  expect(shows({ state: 'live', fresh: true })).toContain('not started yet')
  expect(shows({ state: 'live', fresh: true }, false)).toBe('')
})
it('offers to try again when it takes long or fails, not where only a new link helps', () => {
  expect(shows(late)).toContain('Try again')
  expect(shows({ state: 'live', ...late })).toContain('Try again')
  expect(shows({ state: 'lost' })).toMatch(/Could not reach Studio PC.*Try again/)
  const ended = (reason: string) => shows({ state: 'ended', reason })
  expect(ended('The other computer closed Director.')).toContain('Try again')
  for (const reason of [
    'This device was removed.',
    'Sharing was stopped on the other computer.',
    'That Director was closed on the other computer.',
    'Refused on the other computer.',
    'This link has expired. Ask for a new link.',
    'This is not the computer the link was made on. Nothing was sent to it.',
    'The check of this connection failed. Do not go on; ask for a new link.'
  ]) {
    expect(ended(reason)).not.toContain('Try again')
  }
})
it('keeps one calm line over what was last seen, from the break to the new state', () => {
  for (const state of ['lost', 'connecting', 'live'] as const) {
    const html = shows({ state, reached: true }, false)
    expect(html).toContain('Connection lost. Reconnecting…')
    expect(html).toContain('remote-over')
  }
})
