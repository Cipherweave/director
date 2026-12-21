import { describe, expect, it } from 'vitest'
import { dayLabel, doneGroups, doneView, newestWords, parseOpen, SHOWN } from './done-list'

const NOW = new Date(2026, 11, 19, 21, 0).getTime()
const at = (d: number, h = 12, m = 0) => new Date(2026, 11, 19 - d, h, m).getTime()
const items = (n: number, day = 0) =>
  Array.from({ length: n }, (_, i) => ({ id: `i${i}`, at: at(day, 8, i % 60) }))

describe('dayLabel', () => {
  it('names today, yesterday, then the date', () => {
    expect(dayLabel(at(0, 0, 5), NOW)).toBe('Today')
    expect(dayLabel(at(1, 23, 59), NOW)).toBe('Yesterday')
    expect(dayLabel(at(2), NOW)).toMatch(/Dec/)
    expect(dayLabel(at(2), NOW)).not.toMatch(/2026/)
  })
  it('adds the year only for another year, and says Earlier without a time', () => {
    expect(dayLabel(new Date(2025, 5, 3).getTime(), NOW)).toMatch(/2025/)
    expect(dayLabel(0, NOW)).toBe('Earlier')
  })
  it('keeps the last minute of a day on that day', () => {
    expect(dayLabel(new Date(2026, 11, 18, 23, 59, 59).getTime(), NOW)).toBe('Yesterday')
  })
})
describe('newestWords', () => {
  it('is a clock today and a day line otherwise', () => {
    expect(newestWords(at(0, 18, 23), NOW)).toMatch(/\d/)
    expect(newestWords(at(1, 18, 23), NOW)).toBe('Yesterday')
  })
})
describe('doneGroups', () => {
  it('puts the subject that finished last on top, items newest first, drops empty ones', () => {
    const g = doneGroups([
      { id: 'a', name: 'Old', checks: [{ id: 'x', at: at(3) }] },
      {
        id: 'b',
        name: 'New',
        checks: [
          { id: 'y', at: at(0, 1) },
          { id: 'z', at: at(0, 9) }
        ]
      },
      { id: 'c', name: 'None', checks: [] }
    ])
    expect(g.map((x) => x.id)).toEqual(['b', 'a'])
    expect(g[0].items.map((i) => i.id)).toEqual(['z', 'y'])
    expect(g[0].count).toBe(2)
  })
  it('is empty for no subjects', () => {
    expect(doneGroups([])).toEqual([])
  })
})
describe('doneView', () => {
  const group = (n: number) => doneGroups([{ id: 'g', name: 'Güte 数据', checks: items(n) }])[0]
  it.each([1, 5, 8, 9, 27, 200])('shows the newest %i up to eight and counts the rest', (n) => {
    const v = doneView(group(n), false, NOW)
    expect(v.days.flatMap((d) => d.items).length).toBe(Math.min(n, SHOWN))
    expect(v.hidden).toBe(Math.max(0, n - SHOWN))
  })
  it('shows everything when asked', () => {
    const v = doneView(group(27), true, NOW)
    expect(v.days.flatMap((d) => d.items).length).toBe(27)
    expect(v.hidden).toBe(0)
  })
  it('cuts days in order with one line each, so a restart day never mixes in', () => {
    const g = doneGroups([
      { id: 'g', name: 'G', checks: [...items(2, 0), ...items(2, 1), { id: 'q', at: at(5) }] }
    ])[0]
    expect(doneView(g, true, NOW).days.map((d) => d.label.split(' ')[0])).toEqual([
      'Today',
      'Yesterday',
      expect.stringMatching(/Dec/)
    ])
  })
})
describe('parseOpen', () => {
  it('reads what was saved', () => {
    expect(parseOpen('{"done":true,"subjects":{"a":true},"all":{"a":true}}')).toEqual({
      done: true,
      subjects: { a: true },
      all: { a: true }
    })
  })
  it('drops damage and foreign values', () => {
    expect(parseOpen('nope')).toEqual({ done: false, subjects: {}, all: {} })
    expect(parseOpen(null).done).toBe(false)
    expect(parseOpen('{"done":"yes","subjects":{"a":1,"b":true}}')).toEqual({
      done: false,
      subjects: { b: true },
      all: {}
    })
  })
})
