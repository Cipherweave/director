// A message Director typed that did not go in must never hold up the agent for good. A
// program can swallow the Enter, and one retry can fail the same way. With nothing tried after
// that, the agent would stay on "Typed but not sent: open Terminal" and every later message to it
// would wait behind that one forever.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'
import type { Event } from './provider'
import { critical } from './signals'

vi.mock('./signals', async (original) => ({
  ...(await original<typeof import('./signals')>()),
  critical: vi.fn()
}))

const rule = '─'.repeat(40)
const page = (box = '', above = 'Done.') =>
  `\x1b[2J\x1b[H${above}\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\n  ? for shortcuts`

describe('a typed message the program did not take', () => {
  afterEach(() => vi.useRealTimers())
  const counted = () => vi.mocked(critical).mock.calls.filter(([what]) => what === 'message failed')
  async function open() {
    vi.useFakeTimers()
    vi.mocked(critical).mockClear()
    const events: Event[] = []
    const keys: string[] = []
    const guard = programScreen(
      '',
      (e) => events.push(e),
      (k) => keys.push(JSON.stringify(k)),
      () => false,
      () => {},
      'claude'
    )
    const show = async (box = '', above?: string) => {
      guard.feed(Buffer.from(page(box, above)))
      await vi.advanceTimersByTimeAsync(50)
    }
    await show()
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2500)
    const enters = () => keys.filter((k) => k.endsWith('\\r"}')).length
    const state = () => events.findLast((e) => e.screenState)?.screenState
    return { guard, keys, show, enters, state }
  }

  it('is sent again, with pauses, as long as the box holds exactly our text', async () => {
    const { guard, show, enters, state } = await open()
    expect(state()).toBe('ready')
    guard.ask('Check the footer')
    await show('Check the footer')
    await vi.advanceTimersByTimeAsync(1000)
    expect(enters()).toBe(1)
    // The program swallows every Enter: the text just stands in the box, no hook comes.
    await vi.advanceTimersByTimeAsync(10000)
    expect(state()).toBe('unsent')
    // Before the fix: one more Enter, then nothing for ever.
    await vi.advanceTimersByTimeAsync(30 * 60000)
    expect(enters()).toBeGreaterThan(4)
    // The next Enter is taken: the message goes in, and the terminal can take the next one.
    guard.event('UserPromptSubmit')
    await show('', '✻ Thinking… (1s · esc to interrupt)')
    guard.event('Stop')
    await show('', '● Done.')
    await vi.advanceTimersByTimeAsync(2500)
    expect(state()).toBe('ready')
    expect(() => guard.ask('And the next one')).not.toThrow()
    guard.close()
  })

  it.each([76, 77, 78, 79, 80])(
    'goes in with its Enter and is sent again in Claude, whatever row of %i cells it has',
    async (length) => {
      const { guard, show, enters } = await open()
      const line = `😀${'a'.repeat(length - 2)}`
      guard.ask(`${line}\nend`)
      expect(enters()).toBe(1)
      // Drawn in rows of 78, with the empty row after a full one that Codex makes.
      const rows = [line.slice(0, 78), line.slice(78), 'end']
      await show(rows.join('\r\n  '))
      await vi.advanceTimersByTimeAsync(3 * 60000)
      expect(enters()).toBeGreaterThan(1)
      guard.close()
    }
  )

  it('is no failed message when the program takes it a little later', async () => {
    // Production: a chat at rest for ten minutes took a message after more than ten seconds.
    const { guard, show, state } = await open()
    guard.ask('Check the footer')
    await show('Check the footer')
    await vi.advanceTimersByTimeAsync(10500)
    expect(state()).toBe('unsent')
    guard.event('UserPromptSubmit', 'Check the footer')
    await show('', '✻ Thinking… (1s · esc to interrupt)')
    await vi.advanceTimersByTimeAsync(5 * 60000)
    expect(counted()).toEqual([])
    guard.close()
  })

  it('is a failed message while the program never takes it', async () => {
    const { guard, show } = await open()
    guard.ask('Check the footer')
    await show('Check the footer')
    await vi.advanceTimersByTimeAsync(60000)
    expect(counted().length).toBeGreaterThan(0)
    expect(counted()[0]?.[4]).toEqual({ agent: 'claude', reason: 'no turn' })
    guard.close()
  })

  it('is a failed message when it left the box and nobody knows where to', async () => {
    const { guard, show } = await open()
    guard.ask('Check the footer')
    await show('Check the footer')
    await vi.advanceTimersByTimeAsync(10500)
    await show('')
    await vi.advanceTimersByTimeAsync(8000)
    expect(counted()).toHaveLength(1)
    // The next one goes in at once: that says nothing of the first.
    guard.close()
  })

  it('is sent during a turn the program began by itself while it stood in the box', async () => {
    const { guard, show, enters } = await open()
    guard.ask('Check the footer')
    // A helper's hand-in wakes the program before our Enter: it takes the words in at work too.
    guard.event('PostToolUse')
    await show('Check the footer', '✻ Thinking… (1s · esc to interrupt)')
    await vi.advanceTimersByTimeAsync(1000)
    expect(enters()).toBe(1)
    guard.event('UserPromptSubmit', 'Check the footer')
    await show('', '✻ Thinking… (2s · esc to interrupt)')
    guard.event('Stop')
    await show('', '● Done.')
    await vi.advanceTimersByTimeAsync(20000)
    expect(enters()).toBe(1)
    guard.close()
  })

  it('is sent when our own text starts like a menu answer ("Yes, ...")', async () => {
    // The box row "❯ Yes," once read as a choice menu: Enter was never pressed, and everything
    // that came later waited behind it, across restarts.
    const { guard, show, enters, state } = await open()
    for (const text of ['Yes, water the tomatoes', 'No paint without my OK']) {
      guard.ask(text)
      await show(text)
      await vi.advanceTimersByTimeAsync(1000)
      expect(state()).not.toBe('unsent')
      guard.event('UserPromptSubmit')
      await show('', '✻ Thinking… (1s · esc to interrupt)')
      guard.event('Stop')
      await show('', '● Done.')
      await vi.advanceTimersByTimeAsync(2500)
    }
    expect(enters()).toBe(2)
    expect(state()).toBe('ready')
    guard.close()
  })

  it('still sees a real choice menu drawn in place of the box', async () => {
    const { guard, show, enters } = await open()
    guard.ask('Check the footer')
    await show('Check the footer')
    guard.feed(Buffer.from(`\x1b[2J\x1b[HAllow this command?\r\n❯ 1. Yes\r\n  2. No`))
    await vi.advanceTimersByTimeAsync(30000)
    expect(enters()).toBe(1)
    guard.close()
  })

  it('is sent again in Codex while its box shows exactly our text', async () => {
    vi.useFakeTimers()
    const keys: string[] = []
    const states: (string | undefined)[] = []
    const guard = programScreen(
      '',
      (e) => states.push(e.screenState),
      (k) => keys.push(JSON.stringify(k)),
      () => false,
      () => {},
      'codex'
    )
    const show = async (box: string) => {
      guard.feed(Buffer.from(`\x1b[2J\x1b[H• Done\r\n\r\n› ${box}\r\n\r\n  gpt-6.2-sol`))
      await vi.advanceTimersByTimeAsync(50)
    }
    await show('')
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2500)
    expect(states.at(-1)).toBe('ready')
    guard.ask('Check the footer')
    await show('Check the footer')
    await vi.advanceTimersByTimeAsync(30 * 60000)
    expect(states).toContain('unsent')
    expect(keys.filter((k) => k === '{"data":"\\r"}').length).toBeGreaterThan(4)
    guard.close()
  })

  it('never presses Enter again on words the person typed in Terminal', async () => {
    const { guard, show, enters } = await open()
    guard.ask('Check the footer')
    guard.send({ action: 'input', text: ' and the header' } as never)
    await show('Check the footer and the header')
    await vi.advanceTimersByTimeAsync(30 * 60000)
    expect(enters()).toBe(1)
    guard.close()
  })
})
