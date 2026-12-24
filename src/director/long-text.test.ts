import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claudeBox, showsEndOf } from './claude-box'
import { programScreen } from './program-screen'
import type { Event } from './provider'

const COLS = 80
const ROWS = 24
const rule = '─'.repeat(COLS)
const words = 'Please read the notes of the demo project and write down what is still open. '

/** What Claude shows of a text in its box, as recorded from the real program in 80 by 24. */
function boxed(text: string, room = 7) {
  if (text.length > 1000 || text.split('\n').length > 4) {
    return [rule, `❯ [Pasted text #1 +${text.split('\n').length} lines]`, rule]
  }
  const rows: string[] = []
  for (const line of text.split('\n')) {
    let row = ''
    for (const word of line.split(' ')) {
      if (row && row.length + word.length > COLS - 5) {
        rows.push(row)
        row = ''
      }
      row += (row ? ' ' : '') + word
    }
    rows.push(row)
  }
  const hidden = rows.length - room
  if (hidden <= 0) {
    return [rule, ...rows.map((row, i) => (i ? `  ${row}` : `❯ ${row}`)), rule]
  }
  const top = `─── ↑ ${hidden} more ─`.padEnd(COLS, '─')
  return [top, ...rows.slice(hidden).map((row) => `  ${row}`), rule]
}
const page = (box: string[], above = 'Claude Code') =>
  `\u001b[2J\u001b[H${[above, ...box, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\r\n')}`
const empty = [rule, '❯ \u001b[2mTry "create a util logging.py that…"\u001b[22m', rule]

describe('a scrolled input box', () => {
  it('is found by the line that says how much is hidden', () => {
    const text = words.repeat(9).trim()
    const box = claudeBox(boxed(text).join('\n'))!
    expect(box.cut).toBe(true)
    expect(showsEndOf(box, text)).toBe(true)
    expect(showsEndOf(box, `${text} and more`)).toBe(false)
  })
  it('is not any other picture of lines and rows', () => {
    expect(claudeBox(`${rule}\n  1. Yes\n  2. No\n${rule}`)).toBeUndefined()
    expect(claudeBox(`─── ↑ 2 more ${rule}\nNo indent here\n${rule}`)).toBeUndefined()
  })
})

describe('a text of any length', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) => `Line ${i} of the job`).join('\n')
  const texts: [string, string][] = [
    ['one line', 'Check the footer'],
    ['ten rows', words.repeat(9).trim()],
    ['two parts', `${words.repeat(5)}\n\nWhen it is finished: say so`],
    ['ten lines', lines(10)],
    ['forty lines', lines(40)],
    ['one very long line', words.repeat(60).trim()]
  ]
  async function open(task = '') {
    const keys: string[] = []
    const events: Event[] = []
    const guard = programScreen(
      task,
      (e) => events.push(e),
      (k) => 'data' in k && keys.push(String(k.data)),
      () => false,
      () => {}
    )
    guard.send({ action: 'size', x: COLS, y: ROWS } as never)
    const show = async (box: string[], above?: string) => {
      guard.feed(Buffer.from(page(box, above)))
      await vi.advanceTimersByTimeAsync(50)
    }
    await show(empty)
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(5300)
    return { guard, keys, events, show }
  }
  const enters = (keys: string[]) => keys.filter((k) => k.endsWith('\r')).length
  const pastes = (keys: string[], text: string) => keys.filter((k) => k.includes(text)).length

  it.each(texts)('is sent with one Enter: %s', async (_, text) => {
    for (const first of [true, false]) {
      const { guard, keys, show } = await open(first ? text : '')
      if (!first) {
        guard.ask(text)
      }
      expect(pastes(keys, text)).toBe(1)
      await show(boxed(text))
      await vi.advanceTimersByTimeAsync(1000)
      expect(enters(keys)).toBe(1)
      guard.event('UserPromptSubmit')
      await vi.advanceTimersByTimeAsync(20000)
      expect([enters(keys), pastes(keys, text)]).toEqual([1, 1])
      guard.close()
    }
  })
  it('is sent when the box shows it in a way nobody knows yet', async () => {
    const { guard, keys, show } = await open()
    guard.ask('Check the footer')
    await show([rule, '❯ <1 text>', rule])
    await vi.advanceTimersByTimeAsync(1000)
    expect(enters(keys)).toBe(1)
    guard.close()
  })
  it('goes in with its Enter as one single write, the words that stood there put aside', async () => {
    const { guard, keys, show } = await open()
    await show([rule, '❯ half a thought', rule])
    guard.ask('Check the footer')
    // One write: a letter the person types meanwhile can never be sent along.
    expect(keys).toEqual(['\x13\x1b[200~Check the footer\x1b[201~\r'])
    guard.event('UserPromptSubmit', 'Check the footer')
    await show([rule, '❯ half a thought', rule])
    await vi.advanceTimersByTimeAsync(20000)
    expect(keys).toHaveLength(1)
    guard.close()
  })
  it('never puts words aside while others are: that would destroy those', async () => {
    const { guard, keys, events, show } = await open()
    const above = '                              ◐ medium · /effort · draft stashed'
    await show([rule, '❯ half a thought', rule], above)
    guard.ask('Check the footer')
    await vi.advanceTimersByTimeAsync(20000)
    expect(keys).toEqual([])
    expect(events.filter((e) => e.lost)).toEqual([{ lost: 'once', covered: true }])
    await show(empty, above)
    await vi.advanceTimersByTimeAsync(1000)
    expect(events.some((e) => e.covered === false)).toBe(true)
    guard.close()
  })
  it('does not press Ctrl+S on an empty box: that would bring old words back', async () => {
    const { guard, keys } = await open()
    guard.ask('Check the footer')
    expect(keys).toEqual(['\x1b[200~Check the footer\x1b[201~\r'])
    guard.close()
  })
  it.each([
    [
      'the list of sessions',
      '❯ describe a task for a new session',
      'enter to return · space to reply · ? for shortcuts'
    ],
    ['an opened helper', '❯ Message @general-purpose…', '  ◯ main\r\n❯ ● general-purpose  helper 1']
  ])('is not typed into another box: %s', async (_, box, below) => {
    const { guard, keys, events, show } = await open()
    await show([rule, box, rule, below])
    guard.ask('Check the footer')
    await vi.advanceTimersByTimeAsync(3000)
    expect(keys).toEqual([])
    expect(events.filter((e) => e.lost)).toEqual([{ lost: 'once', covered: true }])
    await show(empty)
    await vi.advanceTimersByTimeAsync(1000)
    expect(events.some((e) => e.covered === false)).toBe(true)
    guard.close()
  })
  it('is typed into the box of a chat with a name', async () => {
    const { guard, keys, show } = await open()
    await show([`${'─'.repeat(COLS - 9)} Prices ─`, '❯ half', rule])
    guard.ask('Check the footer')
    expect(keys).toEqual(['\x13\x1b[200~Check the footer\x1b[201~\r'])
    guard.close()
  })
  it('is never typed twice once Enter was pressed', async () => {
    const { guard, keys, events, show } = await open()
    const text = words.repeat(9).trim()
    guard.ask(text)
    await show(boxed(text))
    await vi.advanceTimersByTimeAsync(1000)
    expect(enters(keys)).toBe(1)
    // The box is empty and no hook came: whether it went in is not known.
    await show(empty, 'Claude Code ')
    await vi.advanceTimersByTimeAsync(20000)
    await show(empty, 'Claude Code')
    await vi.advanceTimersByTimeAsync(6000)
    expect(events.some((e) => e.lost === 'once')).toBe(false)
    guard.close()
  })
})
