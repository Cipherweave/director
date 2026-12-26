import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dataRoot } from './data-root'

const env = { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }
const own = join(env.LOCALAPPDATA, 'Director', 'data')
const place = (extra: object, argv: string[] = [], windows = true) =>
  dataRoot({
    windows,
    env: { ...env, ...extra },
    argv,
    home: '/home/a',
    product: 'Director',
    slug: 'director'
  })

describe('dataRoot', () => {
  it('opens the person own data folder only for a launch they can see', () => {
    expect(place({})).toBe(own)
  })

  it('never gives a hidden launch on Windows the person own data folder', () => {
    const first = place({ DIRECTOR_BACKGROUND_LAUNCH: '1' })
    const second = place({}, ['--director-mouse-check'])
    // A check that still uses the name from before version 1.4.0.
    const third = place({ ORCA_BACKGROUND_LAUNCH: '1' })
    for (const root of [first, second, third]) {
      expect(root).not.toBe(own)
      expect(root.startsWith(own)).toBe(true)
      expect(root).toMatch(/director-check=[0-9a-f]{32}$/)
    }
    expect(first).not.toBe(second)
  })

  it('keeps the check folder a hidden launch names', () => {
    const check = `--director-check=${'a'.repeat(32)}`
    expect(place({ DIRECTOR_BACKGROUND_LAUNCH: '1' }, ['x', check])).toBe(join(own, check.slice(2)))
  })

  it('keeps the data of a Mac where Mac apps keep theirs', () => {
    const mac = { windows: false, mac: true, env: {}, argv: [], home: '/Users/a' }
    expect(dataRoot({ ...mac, product: 'Director', slug: 'director' })).toBe(
      join('/Users/a', 'Library/Application Support', 'Director', 'data')
    )
  })

  it('leaves Linux test copies in their own home', () => {
    expect(place({ DIRECTOR_BACKGROUND_LAUNCH: '1' }, [], false)).toBe(
      join('/home/a', '.local/share', 'director-appimage', 'data')
    )
  })
})
