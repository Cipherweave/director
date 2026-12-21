import { describe, expect, it } from 'vitest'
import { programText, shown, writer } from './writer'
import type { Chat } from './shared'

const row = (text: unknown, extra: object = {}) => ({
  type: 'user',
  message: { content: text },
  ...extra
})
const CROSS =
  '<cross-session-message from="uds:/run/a.sock" from-name="Site">\nThe page is ready.\n</cross-session-message>'
const person = { origin: { kind: 'human' }, promptSource: 'typed' }
/** Every kind that is not his, as Claude Code 2.1.353 writes it down. */
const OTHERS: Record<string, object> = {
  'a message of another agent': row(`Another Claude session sent a message:\n${CROSS}`, {
    isMeta: true,
    origin: { kind: 'peer' },
    promptSource: 'system'
  }),
  'one that came while it worked': {
    type: 'attachment',
    attachment: { type: 'queued_command', prompt: CROSS, isMeta: true, origin: { kind: 'peer' } }
  },
  'a finished task': row('<task-notification>\n<task-id>b1</task-id>\n</task-notification>', {
    origin: { kind: 'task-notification' },
    promptSource: 'system'
  }),
  'a system reminder': row('<system-reminder>Keep it short.</system-reminder>'),
  'a hook text': row('Stop hook feedback: the tests are red'),
  'a hook block': row('<hook-feedback>red</hook-feedback>'),
  'a team note of this app': row('<message id="m1">\nYour helper is done.\n</message>', {
    isMeta: true
  }),
  'where a picture lies': row([{ type: 'text', text: '[Image: source: /home/demo/a.png]' }], {
    isMeta: true
  }),
  'the same without a mark': row('[Image: source: /home/demo/a.png]'),
  'a loaded tool': row('Tool loaded.'),
  'words beside the result of a step': row([
    { type: 'tool_result', content: 'ok' },
    { type: 'text', text: 'Tool loaded.' }
  ]),
  'what a command printed': row('<local-command-stdout>ok</local-command-stdout>'),
  'the digest of earlier work': row('Earlier we built the map.', { isCompactSummary: true })
}

describe('who wrote a message', () => {
  it.each(Object.entries(OTHERS))('is not the person: %s', (_, r) => {
    expect(writer(r as Record<string, unknown>)).toBe('other')
  })
  it('goes by the mark, not by the words', () => {
    // The same words, once typed by him and once put in by the program.
    for (const text of [CROSS, '<system-reminder> what is this?', 'Tool loaded.', 'Fix the menu']) {
      expect(writer(row(text, person))).toBe('person')
      expect(writer(row(text, { origin: { kind: 'peer' } }))).toBe('other')
    }
  })
  it('keeps his words from a program that marks nothing', () => {
    for (const text of [
      'What does <cross-session-message> mean?',
      'Why do I see "Tool loaded" here?',
      'The line [Image: source: a.png] is wrong'
    ]) {
      expect(writer(row(text))).toBe('person')
      expect(programText(text)).toBe(false)
    }
  })
})

describe('what Chat shows', () => {
  const m = (from: string, text: string, extra = {}) =>
    ({ from, text, ...extra }) as Chat['messages'][number]
  const visible = (x: Chat['messages'][number]) => shown(x, 'Site')
  it('shows his words, the answers, the steps and a line of the app for him', () => {
    expect(visible(m('You', 'Fix the menu'))).toBe(true)
    expect(visible(m('You', CROSS, { typed: true }))).toBe(true)
    expect(visible(m('Site', 'Done.'))).toBe(true)
    expect(visible(m('Site', 'Run the tests', { tool: true }))).toBe(true)
    expect(visible(m('Director app', 'New session, same work', { note: true }))).toBe(true)
  })
  it('hides every word of another agent and of the app to an agent, also saved earlier', () => {
    for (const from of ['Director', 'Team', 'Timer', 'Director app', 'Review']) {
      expect(visible(m(from, 'Your helper is done.')), from).toBe(false)
    }
    expect(visible(m('You', CROSS))).toBe(false)
    expect(visible(m('You', '<task-notification>b1</task-notification>'))).toBe(false)
  })
})
