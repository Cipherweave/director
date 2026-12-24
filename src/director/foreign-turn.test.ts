// A wake note reaches an idle manager while the app types a message: the program announces a
// turn that is not ours. That is no receipt. The message stays ours and is sent afterwards,
// exactly once.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'

const rule = '─'.repeat(40)
const busy = '✶ Working… (esc to interrupt)'
const page = (box = '', above = 'Done.') =>
  `\x1b[2J\x1b[H${above}\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\n  ? for shortcuts`
const note = 'Stop hook blocking error from command "Stop": your team has news'

describe('another turn begins while a message is being typed', () => {
  afterEach(() => vi.useRealTimers())
  async function open() {
    vi.useFakeTimers()
    const keys: string[] = []
    const guard = programScreen(
      '',
      () => {},
      (k) => keys.push(JSON.stringify(k)),
      () => false,
      () => {},
      'claude',
      true
    )
    const show = async (box = '', above?: string, ms = 50) => {
      guard.feed(Buffer.from(page(box, above)))
      await vi.advanceTimersByTimeAsync(ms)
    }
    await show()
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2500)
    const enters = () => keys.filter((k) => k.endsWith('\\r"}')).length
    const typings = () => keys.filter((k) => k.includes('Check the footer')).length
    const noteTurn = async (box: string, ms: number, stays = false) => {
      await show(box, busy, Math.min(ms, 1200))
      if (enters() && !stays) {
        // Claude takes it in while it works, and says so.
        box = ''
        guard.event('UserPromptSubmit', 'Check the footer')
      }
      await show(box, busy, ms - 1000)
      guard.event('Stop')
      await show(box, '● Noted.')
      await vi.advanceTimersByTimeAsync(15000)
    }
    return { guard, show, enters, typings, noteTurn }
  }

  it.each([
    ['before the text shows', false, 1200],
    ['once the text stands in the box', true, 1200],
    ['and runs for a minute', true, 60000]
  ])('sends it once when the turn starts %s', async (_, shown, ms) => {
    const { guard, show, enters, typings, noteTurn } = await open()
    guard.ask('Check the footer')
    if (shown) {
      await show('Check the footer')
    }
    guard.event('UserPromptSubmit', note)
    await noteTurn('Check the footer', ms)
    expect(enters()).toBe(1)
    expect(typings()).toBe(1)
    guard.close()
  })

  it('does not press Enter again when the other turn starts after ours', async () => {
    const { guard, show, enters, noteTurn } = await open()
    guard.ask('Check the footer')
    await show('Check the footer', undefined, 1000)
    expect(enters()).toBe(1)
    guard.event('UserPromptSubmit', note)
    await noteTurn('', 1200, true)
    expect(enters()).toBe(1)
    expect(() => guard.ask('And the next one')).not.toThrow()
    guard.close()
  })

  it('presses Enter again when the other turn left our entered text in the box', async () => {
    const { guard, show, enters, typings, noteTurn } = await open()
    guard.ask('Check the footer')
    await show('Check the footer', undefined, 1000)
    expect(enters()).toBe(1)
    guard.event('UserPromptSubmit', note)
    await noteTurn('Check the footer', 1200, true)
    expect(enters()).toBe(2)
    expect(typings()).toBe(1)
    guard.close()
  })

  it('never presses Enter again once the person typed into the terminal', async () => {
    const { guard, show, enters, noteTurn } = await open()
    guard.ask('Check the footer')
    await show('Check the footer')
    guard.send({ action: 'input', id: 'x', text: '!' })
    guard.event('UserPromptSubmit', note)
    await noteTurn('Check the footer!', 1200)
    expect(enters()).toBe(1)
    guard.close()
  })
})
