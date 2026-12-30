import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'
import { terminalDialog } from './terminal-dialog'
import { asks, box, above } from './resume-question-fixture'

function start(first = '') {
  const states: (string | undefined)[] = []
  const keys: { data?: string }[] = []
  const guard = programScreen(
    first,
    (e) => {
      if (e.screenState) {
        states.push(e.screenState)
      }
    },
    (k) => keys.push(k),
    () => false,
    () => {},
    'claude'
  )
  const show = async (text: string) => {
    guard.feed(Buffer.from(`\x1b[2J\x1b[H${text}`))
    await vi.advanceTimersByTimeAsync(100)
  }
  const pressed = () => keys.map((k) => k.data).filter((k) => k !== undefined)
  return { guard, states, show, pressed }
}

describe('the question of Claude how to go on with an old chat', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is answered by the app, once: the whole chat, and nobody is asked', async () => {
    const { guard, states, show, pressed } = start()
    guard.event('SessionStart')
    await show(asks())
    await vi.advanceTimersByTimeAsync(2000)
    expect(pressed()).toEqual(['2'])
    await show(box())
    await vi.advanceTimersByTimeAsync(600000)
    expect(pressed()).toEqual(['2'])
    expect(states).not.toContain('waiting')
    expect(states.at(-1)).toBe('ready')
    guard.close()
  })
  it('is the person’s when the choice of the app changes nothing', async () => {
    const { guard, states, show, pressed } = start()
    guard.event('SessionStart')
    await show(asks())
    await vi.advanceTimersByTimeAsync(600000)
    expect([states.at(-1), pressed()]).toEqual(['waiting', ['2']])
    expect(() => guard.ask('Go on')).toThrow()
    guard.close()
  })
  it('leaves it alone when the person was faster', async () => {
    const { guard, show, pressed } = start()
    guard.event('SessionStart')
    await show(asks())
    guard.send({ action: 'input', text: '\r' } as never)
    await show(box())
    await vi.advanceTimersByTimeAsync(60000)
    expect(pressed()).toEqual(['\r'])
    guard.close()
  })
  it.each([1, 2])('costs no message that opened the chat, its mark on %s', async (at) => {
    const { guard, show, pressed } = start('Go on')
    guard.event('SessionStart')
    await show(asks(at))
    await vi.advanceTimersByTimeAsync(3000)
    await show(box())
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(70000)
    expect(pressed()).toEqual(['2', '\x1b[200~Go on\x1b[201~\r'])
    guard.close()
  })
  it('means nothing when a reply quotes it, or when other questions stand there', async () => {
    const { guard, show, pressed } = start()
    guard.event('SessionStart')
    await show(`${asks()}\r\n${box('  ⏵⏵ auto mode on')}`)
    await vi.advanceTimersByTimeAsync(3000)
    await show(`${above}  Do you want to proceed?\r\n  ❯ 1. Yes\r\n    2. No\r\n`)
    await vi.advanceTimersByTimeAsync(90000)
    // Quoted over a permission question: the last rows are not the question about the chat.
    await show(`${asks()}\r\n  Do you want to proceed?\r\n  ❯ 1. Yes\r\n    2. No\r\n`)
    await vi.advanceTimersByTimeAsync(90000)
    expect(pressed()).toEqual([])
    guard.close()
  })
})

it('is a question of Claude only: in Codex the same words are an answer', () => {
  const answer = '  Your choices:\n  1. Resume from summary\n  2. Start again\n'
  expect(terminalDialog(answer)).toBe('old chat')
  expect(terminalDialog(answer, false)).toBe('')
})
