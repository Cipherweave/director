import { createElement } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Chat } from './shared'
import type * as StepsFile from './Steps'
import type * as SignFile from './WorkingSign'

let Steps: typeof StepsFile.Steps
let WorkingSign: typeof SignFile.WorkingSign
let signWords: typeof SignFile.signWords
let since: typeof SignFile.since
beforeAll(async () => {
  vi.stubGlobal('window', { director: {} })
  ;({ Steps } = await import('./Steps'))
  ;({ WorkingSign, signWords, since } = await import('./WorkingSign'))
})
afterAll(() => vi.unstubAllGlobals())

type Message = Chat['messages'][number]
const step = (text: string, more: Partial<Message> = {}): Message => ({
  from: 'Demo',
  text,
  tool: true,
  at: 1000,
  ended: 3000,
  result: 'done',
  ...more
})
const node = (more: Partial<Chat> = {}) =>
  ({ id: 'a', name: 'Demo', line: '', messages: [], ...more }) as Chat
const sign = (working: boolean) =>
  renderToStaticMarkup(createElement(WorkingSign, { node: node(), working }))
const steps = (all: Message[], live: boolean) =>
  renderToStaticMarkup(createElement(Steps, { steps: all, live }))
const count = (html: string, what: string) => html.split(what).length - 1

describe('the one sign of work', () => {
  it('says in words what runs, or that it writes or thinks', () => {
    expect(signWords(node())).toBe('Thinking')
    expect(signWords(node({ writing: true }))).toBe('Writing a reply')
    const runs = step('Edit a.ts', { result: 'running', doing: 'Editing a.ts' })
    expect(signWords(node({ messages: [runs], writing: true }))).toBe('Editing a.ts')
    expect(signWords(node({ line: 'Confirming handover', messages: [runs] }))).toBe('Reloading')
  })
  it('is one mark with words while it works, and only its kept place while it does not', () => {
    const html = sign(true)
    expect(count(html, 'class="work-mark"')).toBe(1)
    expect(html).toContain('Thinking…')
    const idle = sign(false)
    expect(idle).toContain('class="working-line"')
    expect(count(idle, '<')).toBe(2)
  })
  it('steps carry no turning mark, and stay one row from the first to the last', () => {
    const runs = step('Sent a message to Docs', { result: 'running', command: 'x --spec y' })
    const one = steps([runs], true)
    const more = steps([step('Read a.ts'), runs], true)
    const done = steps([step('Read a.ts'), step('b')], false)
    for (const html of [one, more, done]) {
      expect(html).not.toContain('spinner')
    }
    expect(more).toContain('Sent a message to Docs')
    expect(more).toContain('2 steps')
    expect(count(more, 'class="step"')).toBe(0)
    expect(done).toContain('2 steps · 2s')
  })
  it('counts each turn from its own start, also when the last one was drawn once more as it went', () => {
    const turn = (at: number) => node({ messages: [{ from: 'You', text: 'Hi', at }] })
    expect(since(turn(1000), true)).toBe(1000)
    expect(since(turn(1500), true)).toBe(1000)
    expect(since(turn(1500), false, 1000)).toBe(1000)
    expect(since(turn(1500), false, 1000)).toBe(1000)
    expect(since(turn(9000), true, 1000)).toBe(9000)
    since(turn(9000), false)
    expect(since({ ...turn(9000), workingSince: 20000 }, true)).toBe(20000)
  })
})
