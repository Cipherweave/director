import { describe, expect, it, vi } from 'vitest'
import { parsePrefs, setZoom, stepZoom, STEPS } from './panel-prefs'

describe('panel text size', () => {
  it('steps one at a time and stops at both ends', () => {
    expect(stepZoom(100, 1)).toBe(110)
    expect(stepZoom(100, -1)).toBe(90)
    expect(stepZoom(200, 1)).toBe(200)
    expect(stepZoom(70, -1)).toBe(70)
    expect(stepZoom(175, 0)).toBe(100)
    expect(stepZoom(133, 1)).toBe(110)
  })
  it('every step is reachable from 100 with plus alone', () => {
    let z = 100
    for (let i = 0; i < 20; i++) {
      z = stepZoom(z, 1)
    }
    expect(z).toBe(STEPS.at(-1))
  })
  it('clears only the reset panel from stored text sizes', () => {
    let stored = ''
    vi.stubGlobal('localStorage', {
      getItem: () => stored,
      setItem: (_key: string, value: string) => {
        stored = value
      }
    })
    try {
      setZoom('chat', 125)
      setZoom('map', 150)
      setZoom('map', 100)
      expect(JSON.parse(stored)).toEqual({ big: '', zoom: { chat: 125 } })
    } finally {
      setZoom('chat', 100)
      vi.unstubAllGlobals()
    }
  })
  it('keeps a good stored value and drops a bad one', () => {
    const p = parsePrefs('{"big":"map","zoom":{"chat":125,"map":133,"nope":150,"sys":100}}')
    expect(p).toEqual({ big: 'map', zoom: { chat: 125 } })
    expect(parsePrefs('{{')).toEqual({ big: '', zoom: {} })
    expect(parsePrefs('{"big":"x"}').big).toBe('')
    expect(parsePrefs(null)).toEqual({ big: '', zoom: {} })
  })
})
