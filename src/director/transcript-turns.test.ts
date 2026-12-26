import { beforeAll, describe, expect, it } from 'vitest'
import type * as Turns from './transcript-turns'

let turnsIn: typeof Turns.turnsIn
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ turnsIn } = await import('./transcript-turns'))
})
const row = (type: string, content: unknown, extra: object = {}) =>
  JSON.stringify({
    sessionId: 's',
    type,
    timestamp: '2026-12-18T18:00:00Z',
    message: { content },
    ...extra
  })

describe('a transcript read as a conversation', () => {
  it('keeps what the person asked and the agent answered, and nothing else', () => {
    const text = [
      row('user', 'Build the map'),
      row('assistant', [
        { type: 'thinking', thinking: 'PRIVATE' },
        { type: 'text', text: 'On it.' }
      ]),
      row('assistant', [{ type: 'tool_use', name: 'Bash', input: { command: 'PRIVATE' } }]),
      row('user', [{ type: 'tool_result', content: 'PRIVATE' }]),
      row('user', '<task-notification><status>completed</status></task-notification>'),
      row('user', '<system-reminder>PRIVATE</system-reminder>'),
      row('user', 'PRIVATE', { isMeta: true }),
      row('assistant', [{ type: 'text', text: 'PRIVATE' }], { isSidechain: true }),
      row('user', 'PRIVATE', { sessionId: 'another' }),
      '{broken',
      row('user', 'Earlier we built the map.', { isCompactSummary: true }),
      row('user', [{ type: 'text', text: 'Now fix Reload' }])
    ].join('\n')
    const turns = turnsIn(text, 's', 'Director', true)
    expect(turns.map((t) => [t.from, t.text, t.summary])).toEqual([
      ['You', 'Build the map', false],
      ['Director', 'On it.', false],
      ['You', 'Earlier we built the map.', true],
      ['You', 'Now fix Reload', false]
    ])
    expect(JSON.stringify(turns)).not.toMatch(/PRIVATE/)
  })
  it('drops a first line that was cut off', () => {
    const text = `${row('user', 'cut').slice(20)}\n${row('user', 'whole')}`
    expect(turnsIn(text, 's', 'Director', false).map((t) => t.text)).toEqual(['whole'])
  })
})
