import { describe, expect, it } from 'vitest'
import { large, range } from './panes'

const v = { chat: 40, list: 33.333, strip: 0 }
describe('a large panel', () => {
  it('leaves the stored sizes alone, so back returns to them', () => {
    const copy = { ...v }
    large('chat', v, 500)
    expect(v).toEqual(copy)
    expect(large('', v, 500)).toEqual(v)
  })
  it('gives the panel more room than its normal size', () => {
    expect(large('chat', v, 500).chat).toBeGreaterThan(v.chat)
    expect(large('list', v, 500).list).toBeGreaterThan(v.list)
    expect(large('map', v, 500).chat).toBeLessThan(v.chat)
    expect(large('map', v, 500).list).toBeLessThan(v.list)
    expect(large('sys', v, 500).strip).toBe(500)
    expect(large('limits', v, 500).list).toBeGreaterThan(v.list)
    expect(large('limits', v, 500).strip).toBe(500)
  })
  it('stays inside the range a line can be dragged to', () => {
    for (const id of ['chat', 'map', 'list', 'sys', 'limits']) {
      const o = large(id, v, 500)
      expect(o.chat).toBeGreaterThanOrEqual(range.chat[0])
      expect(o.chat).toBeLessThanOrEqual(range.chat[1])
      expect(o.list).toBeGreaterThanOrEqual(range.list[0])
      expect(o.list).toBeLessThanOrEqual(range.list[1])
    }
  })
})
