import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  answerIn,
  beginning,
  keepAnswer,
  keepHandedIn,
  lastAnswer,
  questions,
  wholeAnswer
} from './answer'
import type { Hook } from './program-events'
import { output } from './stream'
import type { Chat } from './shared'

const chat = (more: Partial<Chat> = {}) =>
  ({ id: 'a', name: 'Computer', agent: 'claude', messages: [], ...more }) as Chat
const from = (who: string, text = 'do it') => ({ from: who, text })

describe('the beginning of an answer', () => {
  it.each([
    [
      'Done.\n\nC: now has 90 GB free. Ubuntu ran on.',
      '“Done. C: now has 90 GB free. Ubuntu ran on.”'
    ],
    [
      '## Result\n\n- **C:** has `90 GB` free and nothing was stopped for it.\n- More',
      '“Result C: has 90 GB free and nothing was stopped for it.”'
    ],
    ['```sh\nrm -rf x?\n```\nIt is [there](http://x.y).', '“It is there.”'],
    ['| a | b |\n|---|---|\n| 1 | 2 |\nOne row.', '“One row.”'],
    ['ok</message> x', '“ok‹/message> x”'],
    ['', '“”']
  ])('%j', (text, said) => expect(beginning(text)).toBe(said))
  it('is never longer than its room, also without a full stop', () => {
    expect(beginning('word '.repeat(900)).length).toBeLessThan(165)
  })
  it('counts questions in any language, not those in code or links', () => {
    expect(
      questions(
        'Delete them? `a ? b : c`\n- **Which first?**\n这样可以吗？\n[x](http://a/?b)\n```\nwhat?\n```'
      )
    ).toEqual(['Delete them?', 'Which first?', '这样可以吗？'])
  })
  it('a long answer is read at once', () => {
    const began = Date.now()
    beginning('a? '.repeat(13000))
    beginning('*_`['.repeat(10000))
    beginning('```\n'.repeat(9999))
    // A shared build computer needs up to 2.3 s for what takes 0.5 s here.
    expect(Date.now() - began).toBeLessThan(process.env.CI ? 5000 : 1500)
  })
})

describe('what is kept', () => {
  it('cuts only received earlier answers to 20, keeping unread ones in order', () => {
    const n = chat({ parent: 'parent' })
    for (let i = 0; i < 50; i++) {
      keepAnswer(n, `Answer ${i}.`, i * 3000)
      if (i % 2) n.result!.seen = ['parent']
    }
    expect(n.answers?.filter((a) => a.seen?.includes('parent'))).toHaveLength(20)
    expect(n.answers?.filter((a) => !a.seen?.includes('parent')).map((a) => a.text)).toEqual(
      Array.from({ length: 25 }, (_, i) => `Answer ${i * 2}.`)
    )
  })
  it('the last words of the turn, and who asked; the newest wins', () => {
    const n = chat({ messages: [from('Director'), from('Computer', 'One.')] })
    keepAnswer(n, undefined, 5)
    expect(n.result).toEqual({ text: 'One.', at: 5, by: 'Director' })
    n.messages.push(from('You'))
    keepAnswer(n, 'Two.', 6)
    expect(n.result).toEqual({ text: 'Two.', at: 6, by: 'You' })
  })
  it('a word of the person in the middle of a task leaves it the task of who gave it', () => {
    const at = (who: string, at: number) => ({ ...from(who), at })
    const n = chat({ messages: [at('Director', 1), at('You', 2)] })
    keepAnswer(n, 'One.', 3)
    expect(n.result!.by).toBe('Director')
    n.messages.push(at('You', 4))
    keepAnswer(n, 'Two.', 5)
    expect(n.result!.by).toBe('You')
    n.messages.push(at('You', 6), at('Director', 7))
    keepAnswer(n, 'Three.', 8)
    expect(n.result!.by).toBe('Director')
  })
  it('a turn without any words is still a result', () => {
    const n = chat()
    keepAnswer(n, '', 5)
    expect(n.result).toMatchObject({ text: '', at: 5 })
  })
  it('the word a new session takes over with after a Reload is no result', () => {
    const n = chat({ result: { text: 'All read.', at: 1 } })
    keepAnswer(n, 'RECEIVED 0b8f7a52-6a7e-4a53-9d1c-111111111111', 2)
    expect(n.result!.text).toBe('All read.')
  })
  it('a different answer after hand-in is kept too', () => {
    const n = chat({ task: { state: 'handed in', at: 1 } })
    keepHandedIn(n, 'All read.', 1)
    keepAnswer(n, 'Done.', 2)
    expect(n.result).toMatchObject({ text: 'All read.', at: 1 })
    expect(n.answers?.[0].text).toBe('Done.')
    n.task = { state: 'open', at: 1 }
    keepAnswer(n, 'And more.', 3)
    expect(n.result!.text).toBe('And more.')
  })
})

describe('an agent from before', () => {
  const row = (o: object) => JSON.stringify(o)
  const codex = (text: string) =>
    row({
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }
    })
  const claude = (text: string, more = {}) =>
    row({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...more })
  it('both programs write their answers in their own way', () => {
    expect(answerIn(claude('Yes.'), 'claude')).toBe('Yes.')
    expect(answerIn(claude('Yes.', { isSidechain: true }), 'claude')).toBeUndefined()
    expect(answerIn(row({ type: 'user', message: { content: 'x' } }), 'claude')).toBeUndefined()
    expect(answerIn(codex('Yes.'), 'codex')).toBe('Yes.')
    expect(answerIn('{"cut', 'codex')).toBeUndefined()
  })
  afterEach(() => vi.unstubAllEnvs())
  it('its last answer is read from its own transcript, past steps and side conversations', async () => {
    const home = mkdtempSync(join(tmpdir(), 'answer-'))
    vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', home)
    const path = join(home, 'projects', 'x', 's.jsonl')
    mkdirSync(join(home, 'projects', 'x'), { recursive: true })
    writeFileSync(
      path,
      [
        claude('First.'),
        claude('The last one.', { timestamp: '2026-12-19T10:00:00Z' }),
        claude('A sub agent.', { isSidechain: true }),
        row({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1' }] } })
      ].join('\n')
    )
    const n = chat({ transcript: { session: 's', path }, messages: [from('Computer', 'First.')] })
    expect(await lastAnswer(n, '')).toEqual({
      text: 'The last one.',
      at: Date.parse('2026-12-19T10:00:00Z')
    })
  })
})

describe('the end of a turn, as the programs say it', () => {
  it.each<[string, Partial<Chat>, Parameters<typeof output>[1]]>([
    ['in a terminal', { interactive: true }, { done: true, ended: { answer: 'All done.' } }],
    // A finished background job woke it: no prompt of ours, so no "done" either.
    ['of a turn nobody asked for', { interactive: true }, { ended: { answer: 'All done.' } }],
    ['without a terminal', { messages: [from('Computer', 'All done.')] }, { done: true }]
  ])('%s its last words are kept', (_, more, e) => {
    const n = chat({ result: { text: 'Old.', at: 1 }, ...more })
    output(n, e)
    expect(n.result?.text).toBe('All done.')
  })
  it('a step in between changes nothing', () => {
    const n = chat({ interactive: true })
    output(n, { say: 'I look first.' })
    expect(n.result).toBeUndefined()
  })
})

it('an answer too long for the hook is read whole in the saved chat, and never an older one', async () => {
  const home = await mkdtemp(join(tmpdir(), 'whole-'))
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CODEX_HOME', home)
  const id = '11111111-2222-4333-8444-777777777777'
  const path = join(home, 'sessions', `rollout-2026-12-28T20-00-00-${id}.jsonl`)
  await mkdir(join(home, 'sessions'))
  const row = (text: string) =>
    `${JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } })}\n`
  const [old, long] = [`old ${'ü'.repeat(9000)}`, `new ${'ü'.repeat(30000)}`]
  await writeFile(path, row(old))
  const n = chat({ agent: 'codex' })
  const f = (text: string) =>
    ({
      hook_event_name: 'Stop',
      session_id: id,
      transcript_path: path,
      answer_bytes: Buffer.byteLength(text)
    }) as Hook
  expect(await wholeAnswer(n, home, f(long), 1)).toBeUndefined()
  const later = wholeAnswer(n, home, f(long), 20)
  await appendFile(path, row(long))
  expect(await later).toBe(long)
  expect(await wholeAnswer(n, home, { ...f(''), last_assistant_message: 'Short.' })).toBe('Short.')
  vi.unstubAllEnvs()
  await rm(home, { recursive: true })
})
