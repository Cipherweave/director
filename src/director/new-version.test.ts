import { afterEach, expect, it, vi } from 'vitest'
import { about } from './setup'

vi.mock('electron', () => ({ app: { getVersion: () => '1.4.18' } }))
afterEach(() => vi.unstubAllGlobals())

const says = (tag_name: string, ok = true) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok, json: async () => ({ tag_name }) }))
  )

it('names the new version and gives the page with its downloads', async () => {
  says('v1.5.0')
  expect(await about()).toEqual({
    text: 'Version 1.5.0 is available. You have 1.4.18.',
    page: 'https://github.com/Cipherweave/director/releases/tag/v1.5.0'
  })
})

it.each(['v1.4.18', 'v1.4.9'])('offers no page for %s', async (tag) => {
  says(tag)
  expect(await about()).toEqual({ text: 'You have the newest version, 1.4.18.' })
})

it('says when it could not look, and does not call that the newest version', async () => {
  says('v1.5.0', false)
  expect((await about()).text).toMatch(/^Could not check/)
  says('v2.0.0/../../elsewhere')
  expect(await about()).toEqual({ text: expect.stringMatching(/^Could not check/) })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Promise.reject(new Error('offline')))
  )
  expect((await about()).text).toMatch(/^Could not check/)
})
