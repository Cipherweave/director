import { beforeAll, describe, expect, it } from 'vitest'
import type * as Events from './program-events'

let replyModel: typeof Events.replyModel
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ replyModel } = await import('./program-events'))
})

const row = (type: string, at: string, extra: object = {}) =>
  JSON.stringify({ type, timestamp: at, ...extra })
const reply = (at: string, model: string, extra: object = {}) =>
  row('assistant', at, { message: { model, content: [] }, ...extra })
const since = Date.parse('2026-12-18T18:00:00Z')

describe('the model of a session opened by id', () => {
  it('is the model that wrote the newest reply of this run', () => {
    const tail = [
      'cut off end of an earlier row"}',
      reply('2026-12-18T17:00:00Z', 'claude-opus-5-5'),
      row('user', '2026-12-18T18:01:00Z'),
      reply('2026-12-18T18:01:05Z', 'claude-fable-5-2'),
      row('user', '2026-12-18T18:01:09Z')
    ].join('\n')
    expect(replyModel(tail, since)).toEqual({ model: 'claude-fable-5-2' })
  })
  it('comes with the thinking level, also where it is only Claude’s own setting', () => {
    const at = '2026-12-18T18:01:05Z'
    const tail = (effort: unknown) => `x\n${reply(at, 'claude-opus-5-6', { effort })}`
    expect(replyModel(tail('xhigh'), since)).toEqual({ model: 'claude-opus-5-6', effort: 'xhigh' })
    expect(replyModel(tail('<b>'), since)).toEqual({ model: 'claude-opus-5-6' })
  })
  it('reads a transcript whatever its spacing', () => {
    const spaced = JSON.stringify(
      {
        type: 'assistant',
        timestamp: '2026-12-18T18:05:00Z',
        message: { model: 'claude-opus-5-5' }
      },
      null,
      1
    ).replaceAll('\n', '')
    expect(replyModel(`x\n${spaced}`, since)).toEqual({ model: 'claude-opus-5-5' })
  })
  it('never guesses from a reply written before this run', () => {
    const tail = ['x', reply('2026-12-18T17:00:00Z', 'claude-opus-5-5')].join('\n')
    expect(replyModel(tail, since)).toBeUndefined()
  })
  it('ignores sub agents, filler rows and broken lines', () => {
    const tail = [
      'x',
      reply('2026-12-18T18:02:00Z', 'claude-sonnet-5-5'),
      reply('2026-12-18T18:03:00Z', 'claude-haiku-5-5', { isSidechain: true }),
      reply('2026-12-18T18:04:00Z', '<synthetic>'),
      '{"type":"assistant", broken'
    ].join('\n')
    expect(replyModel(tail, since)).toEqual({ model: 'claude-sonnet-5-5' })
  })
})
