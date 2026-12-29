import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'
import { terminalDialog } from './terminal-dialog'

// As Claude Code draws it over an old chat and in place of its input box.
const rule = '─'.repeat(78)
const above = `● The page is finished.\r\n\r\n✻ Brewed for 4s · done Monday 3:15 PM\r\n\r\n${rule}\r\n`
const asks = (at = 1) => {
  const row = (n: number, words: string) =>
    `  ${at === n ? '\x1b[38;5;153m❯ ' : '  '}\x1b[38;5;248m${n}. \x1b[0m${words}\r\n`
  return `${above}  \x1b[1mThis session is 9h 5m old and 300.5k tokens.\r\n\r\n  \x1b[0mResuming the full session uses a lot of your usage limits. Resuming from\r\n  a summary uses less.\r\n\r\n${row(1, 'Resume from summary (instant, recommended)')}${row(2, 'Resume full session as-is')}${row(3, "Don't ask again")}\r\n  enter to confirm · esc to cancel`
}
const box = (below = '') => `${above}❯ \r\n${rule}\r\n${below}`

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

  it('is the person’s to answer: the app presses no key, however long it stays', async () => {
    const { guard, states, show, pressed } = start()
    guard.event('SessionStart')
    await show(asks())
    await vi.advanceTimersByTimeAsync(600000)
    expect([states.at(-1), pressed()]).toEqual(['waiting', []])
    expect(() => guard.ask('Go on')).toThrow()
    guard.close()
  })
  it.each([1, 2])('costs no message that opened the chat, answered with %s', async (at) => {
    const { guard, show, pressed } = start('Go on')
    guard.event('SessionStart')
    await show(asks(at))
    await vi.advanceTimersByTimeAsync(10000)
    guard.send({ action: 'input', text: '\r' } as never)
    await show(box())
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(70000)
    expect(pressed()).toEqual(['\r', '\x1b[200~Go on\x1b[201~\r'])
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
