import {
  initial,
  roomShown,
  teamOf,
  turnDownOnly,
  validSettings,
  type Preferences
} from './preferences'
import { describe, expect, it } from 'vitest'

const t = (mode: 'automatic' | 'tell' | 'off', atMost?: number, keep = 15) => ({
  mode,
  atMost,
  keep
})

describe('team size settings', () => {
  it('an old settings file loads with the defaults', () => {
    const old = { ...initial }
    for (const key of ['team', 'atMost', 'keep', 'teamTold'] as const) {
      delete old[key]
    }
    expect(teamOf(old as Preferences)).toEqual(t('automatic'))
    expect(validSettings(old as Preferences)).toBe(true)
    expect(teamOf(null)).toEqual(t('automatic'))
  })
  it('a wrong value never stops the start', () => {
    const bad = { ...initial, team: 'loud', atMost: -3, keep: 'x' } as unknown as Preferences
    expect(teamOf(bad)).toEqual(t('automatic'))
    expect(validSettings(bad)).toBe(true)
    expect(teamOf({ ...initial, atMost: 2.5, keep: 400 }).keep).toBe(15)
    expect(teamOf({ ...initial, atMost: 2.5 }).atMost).toBeUndefined()
    expect(teamOf({ ...initial, team: 'off', atMost: 4, keep: 0 })).toEqual(t('off', 4, 0))
  })
  it('an agent can only turn it down', () => {
    expect(turnDownOnly(t('automatic'), { mode: 'tell' }).mode).toBe('tell')
    expect(turnDownOnly(t('tell'), { mode: 'automatic' }).mode).toBe('tell')
    expect(turnDownOnly(t('off'), { mode: 'automatic' }).mode).toBe('off')
    expect(turnDownOnly(t('tell'), { mode: 'off' }).mode).toBe('off')
    expect(turnDownOnly(t('automatic'), { atMost: 3 }).atMost).toBe(3)
    expect(turnDownOnly(t('automatic', 3), { atMost: 5 }).atMost).toBe(3)
    expect(turnDownOnly(t('automatic', 3), { atMost: undefined }).atMost).toBe(3)
    expect(turnDownOnly(t('automatic', 3), { atMost: 0 }).atMost).toBe(3)
    expect(turnDownOnly(t('automatic', 3), { atMost: 1 }).atMost).toBe(1)
    expect(turnDownOnly(t('automatic'), { keep: 30 }).keep).toBe(30)
    expect(turnDownOnly(t('automatic', undefined, 30), { keep: 5 }).keep).toBe(30)
    expect(turnDownOnly(t('automatic'), { keep: Number.NaN }).keep).toBe(15)
    expect(turnDownOnly(t('tell', 2, 20), {})).toEqual(t('tell', 2, 20))
  })
  it('the cap lowers the room shown, Off leaves it', () => {
    expect(roomShown(6, 2, t('automatic', 4))).toBe(2)
    expect(roomShown(1, 2, t('tell', 4))).toBe(1)
    expect(roomShown(6, 5, t('automatic', 4))).toBe(0)
    expect(roomShown(6, 2, t('off', 4))).toBe(6)
    expect(roomShown(6, 2, t('automatic'))).toBe(6)
  })
})
