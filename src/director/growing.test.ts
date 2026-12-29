import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remend from 'remend'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type * as Stream from './stream'
import { drafts, showable } from './growing'
import type { Hook } from './program-events'
import type { Event } from './frame'
import type { Chat } from './shared'

let output: typeof Stream.output, reflect: typeof Stream.reflect
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ output, reflect } = await import('./stream'))
})

/** One real answer of Claude 2.1.353, as its hook gave it. */
const sample: Hook[] = readFileSync(join(__dirname, 'fixtures/message-display.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line))
const full = sample.map((f) => f.delta).join('')
const batch = (message_id: string, index: number, delta: string, final = false, extra = {}) =>
  ({
    hook_event_name: 'MessageDisplay',
    session_id: 's',
    message_id,
    index,
    delta,
    final,
    ...extra
  }) as Hook
const chat = () =>
  ({ name: 'Agent', agent: 'claude', state: 'Working', messages: [] }) as unknown as Chat
const texts = (n: Chat) => n.messages.map((m) => m.text)

/** A whole text in batches of one line each, as events. */
function lines(id: string, text: string) {
  const all = text.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const draft = drafts()
  return all
    .map((line, i) => draft(batch(id, i, line, i === all.length - 1)))
    .filter((e): e is Event => !!e)
}

describe('the recorded answer', () => {
  it('grows from the first batch on and ends as the whole text', () => {
    const draft = drafts()
    const seen = sample.map((f) => draft(f)?.delta)
    expect(seen[0]).toBe(sample[0].delta)
    expect(seen.at(-1)).toBe(full)
    const shown = seen.filter((s) => s !== undefined)
    shown.forEach((s) => expect(full.startsWith(s!)).toBe(true))
  })
  it('is one message that becomes exactly the text of the transcript', () => {
    const n = chat()
    const draft = drafts()
    for (const f of sample) {
      const e = draft(f)
      if (e) {
        output(n, e)
      }
      expect(n.messages).toHaveLength(1)
    }
    expect(n.messages[0].partial).toBe(false)
    output(n, { say: `${full}` })
    output(n, { done: true })
    expect(texts(n)).toEqual([full])
    // A line that comes late changes nothing any more.
    output(n, { delta: 'Index', grow: { id: n.messages[0].grow!.id, final: false } })
    expect(texts(n)).toEqual([full])
  })
})

describe('what is shown of an unfinished text', () => {
  const doc = [
    '# Report',
    '',
    'The **site** is ready.',
    '',
    '1. First step',
    '',
    '   ```bash',
    '   npm test',
    '',
    '   npm run lint',
    '   ```',
    '2. Second `step`',
    '',
    '| Page | Time |',
    '|---|---:|',
    '| Home | 2 s |',
    '| Notes | 3 s |',
    '',
    '```ts',
    'const a = `b|c`',
    '| not | a table |',
    '```',
    '',
    '> A quote',
    '',
    '- one',
    '- two',
    '',
    'Done.'
  ].join('\n')
  const html = (text: string, partial: boolean) =>
    renderToStaticMarkup(
      createElement(
        Markdown,
        { remarkPlugins: [remarkGfm], skipHtml: true },
        partial ? remend(text) : text
      )
    )
  it('never shows an empty code frame or a table that is not complete', () => {
    for (const e of lines('a', doc)) {
      const now = html(e.delta!, !e.grow!.final)
      expect(now).not.toMatch(/<code[^>]*>\s*<\/code>/)
      expect(now).not.toMatch(/<p>[^<]*\|[^<]*\|/)
      expect(now.includes('<table') && !now.includes('Notes')).toBe(false)
    }
  })
  it('never takes back or redraws what was shown: every picture is the start of the last one', () => {
    // A list item gets its own paragraph once a blank line follows in it: the same place on screen.
    const even = (s: string) => s.replace(/<\/?p>|\s+/g, '')
    const open = (s: string) =>
      s.replace(/(?:\s|<\/(?:p|code|pre|li|ol|ul|table|tbody|blockquote)>)+$/, '')
    for (const text of [doc, full]) {
      const last = even(html(text, false))
      for (const e of lines('a', text)) {
        const now = even(open(html(e.delta!, !e.grow!.final)))
        expect(last.slice(0, now.length)).toBe(now)
      }
    }
  })
  it('keeps lines with a bar in running text and in code', () => {
    expect(showable('Use a | b here\n')).toBe('Use a | b here\n')
    expect(showable('```\n| a |\n')).toBe('```\n| a |\n')
    expect(showable('Text\n\n| a | b |\n')).toBe('Text\n\n')
    expect(showable('Text\n\n| a |\n|---|\n| 1 |\n')).toBe('Text\n\n')
    expect(showable('| a |\n|---|\n| 1 |\n\n')).toBe('| a |\n|---|\n| 1 |\n\n')
    expect(showable('Text\n\n```js\n\n')).toBe('Text\n\n')
  })
})

describe('batches', () => {
  it('puts them in order, takes each once, and stops at a gap or a cut', () => {
    const draft = drafts()
    expect(draft(batch('a', 1, 'two\n'))).toBeUndefined()
    expect(draft(batch('a', 0, 'one\n'))?.delta).toBe('one\ntwo\n')
    expect(draft(batch('a', 1, 'two\n'))).toBeUndefined()
    expect(draft(batch('a', 3, 'four\n'))).toBeUndefined()
    expect(draft(batch('b', 0, 'long', false, { cut: true }))?.delta).toBe('long')
    expect(draft(batch('b', 1, 'rest', true))).toBeUndefined()
  })
  it('ends on final, also when that brings no text', () => {
    const draft = drafts()
    draft(batch('a', 0, 'one\n'))
    expect(draft(batch('a', 1, '', true))).toEqual({
      delta: 'one\n',
      grow: { id: 'a', final: true }
    })
    expect(draft(batch('c', 0, '', true))).toBeUndefined()
  })
  it('leaves out a helper of the program', () => {
    expect(drafts()(batch('a', 0, 'x\n', false, { agent_id: 'h' }))).toBeUndefined()
  })
})

describe('in the Chat', () => {
  const step = (toolId: string) => ({ note: 'Run it', command: 'x', toolId })
  const play = (n: Chat, events: Event[]) => events.forEach((e) => output(n, e))
  it('keeps each text at its place between the steps', () => {
    const n = chat()
    play(n, lines('a', 'First I look.\nThen I fix.'))
    play(n, [
      { say: 'First I look.\nThen I fix.', beforeTool: 't1' },
      step('t1'),
      { finished: 't1' }
    ])
    play(n, lines('b', 'All fixed.'))
    expect(texts(n)).toEqual(['First I look.\nThen I fix.', 'Run it', 'All fixed.'])
    play(n, [{ say: 'All fixed.' }, { done: true }])
    expect(texts(n)).toEqual(['First I look.\nThen I fix.', 'Run it', 'All fixed.'])
  })
  it('takes the exact text in also when the step came before it', () => {
    const n = chat()
    play(n, [...lines('a', 'I look.'), step('t1')])
    play(n, lines('b', 'Good'))
    play(n, [{ say: 'I look.', beforeTool: 't1' }])
    expect(texts(n)).toEqual(['I look.', 'Run it', 'Good'])
    const late = chat()
    play(late, [step('t1'), ...lines('a', 'I look.'), { say: 'I look.', beforeTool: 't1' }])
    expect(texts(late)).toEqual(['I look.', 'Run it'])
  })
  it('gives no second copy when the lines are late, missing, or begun again', () => {
    const late = chat()
    play(late, [{ say: 'All good.\nBye.' }, ...lines('a', 'All good.\nBye.')])
    expect(texts(late)).toEqual(['All good.\nBye.'])
    const part = chat()
    play(part, [lines('a', 'All good.\nBye.')[0], { say: 'All good.\nBye.' }, { done: true }])
    expect(texts(part)).toEqual(['All good.\nBye.'])
    const again = chat()
    play(again, [lines('a', 'All good.\nBye.')[0], ...lines('b', 'All good.\nBye.')])
    play(again, [{ say: 'All good.\nBye.' }])
    expect(texts(again)).toEqual(['All good.\nBye.'])
  })
  it('keeps what was shown when it is stopped, and the next answer is its own message', () => {
    vi.useFakeTimers({ now: 1 })
    const n = chat()
    const view = { board: { nodes: [n] } } as unknown as Parameters<typeof reflect>[0]
    play(n, [lines('a', 'Part one.\nPart two.')[0]])
    expect(n.writing).toBe(true)
    reflect(view, n, { screenState: 'idle' })
    expect(n.messages[0]).toMatchObject({ text: 'Part one.\n', partial: false })
    expect(n.writing).toBe(false)
    reflect(view, n, { user: 'Go on' })
    play(n, [...lines('b', 'Part one. And more.'), { say: 'Part one. And more.' }, { done: true }])
    expect(texts(n)).toEqual(['Part one.\n', 'Go on', 'Part one. And more.'])
    vi.useRealTimers()
  })
  it('keeps one copy when the next question is there before the end of the turn is told', () => {
    const n = chat()
    const ask = (text: string) => n.messages.push({ at: 1, from: 'You', text })
    ask('Is it ready?')
    lines('a', 'Not ready.').forEach((e) => output(n, e))
    ask('Why?')
    // Claude told the end of the first turn 27 seconds late, with the next question already taken.
    output(n, { say: 'Not ready.' })
    expect(texts(n)).toEqual(['Is it ready?', 'Not ready.', 'Why?'])
    lines('b', 'Not ready.').forEach((e) => output(n, e))
    output(n, { say: 'Not ready.' })
    expect(texts(n)).toEqual(['Is it ready?', 'Not ready.', 'Why?', 'Not ready.'])
  })
  it('says the same short thing twice when it was said twice', () => {
    const n = chat()
    play(n, [...lines('a', 'Done.'), { say: 'Done.', beforeTool: 't1' }, step('t1')])
    play(n, [...lines('b', 'Done.'), { say: 'Done.' }, { done: true }])
    expect(texts(n)).toEqual(['Done.', 'Run it', 'Done.'])
  })
})
