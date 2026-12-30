import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boxText, REST, running } from './idle-prompt'
import { programScreen } from './program-screen'
import type { Event } from './provider'
import type { CommandRow } from './unread'

const rule = '─'.repeat(40)
const page = (above: string, box = '') =>
  `${above}\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\n  ? for shortcuts`
const clear = '\u001b[2J\u001b[H'

describe('the input box on the screen', () => {
  it('is read from between its two lines, for both programs', () => {
    expect(boxText(page('Done.').replaceAll('\r', ''), 'claude')).toBe('')
    expect(boxText(page('❯ old words', 'half typed').replaceAll('\r', ''), 'claude')).toBe(
      'half typed'
    )
    expect(boxText('❯ 1. Yes\n  2. No', 'claude')).toBeUndefined()
    expect(boxText('• Done\n\n› \n\n  gpt-6.2-sol', 'codex')).toBe('')
    expect([running('✻ Thinking… (3s)'), running('● Done. Nothing more…')]).toEqual([true, false])
  })
})

describe('a program at its idle prompt is idle, whatever was or was not reported', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  function open() {
    const events: Event[] = []
    const chat: { row: CommandRow } = { row: undefined }
    const guard = programScreen(
      '',
      (e) => events.push(e),
      () => {},
      () => false,
      () => {},
      'claude',
      { command: async () => chat.row }
    )
    const feed = async (text: string) => {
      guard.feed(Buffer.from(clear + text))
      await vi.advanceTimersByTimeAsync(50)
    }
    const state = () => events.findLast((e) => e.screenState)?.screenState
    return { guard, events, feed, state, chat }
  }
  const settle = () => vi.advanceTimersByTimeAsync(REST + 2200)
  it('attached session whose background command was cut off: a turn with no hook ends', async () => {
    const { guard, feed, state } = open()
    await feed(page(''))
    guard.event('SessionStart')
    await settle()
    // The program writes its task notice and starts a turn of its own: no prompt hook.
    await feed(page('✻ Thinking… (1s · esc to interrupt)'))
    expect(state()).toBe('busy')
    // It ends without a Stop hook ("No response requested.").
    await feed(page('● No response requested.'))
    await settle()
    expect(state()).toBe('ready')
    guard.close()
  })
  it('a local command typed for the agent is done when the prompt is back', async () => {
    const { guard, events, feed, state, chat } = open()
    await feed(page(''))
    guard.event('SessionStart')
    await settle()
    guard.ask('/rename Prices')
    await feed(page('', '/rename Prices'))
    await vi.advanceTimersByTimeAsync(800)
    await feed(page('⎿ Session renamed'))
    chat.row = 'ran'
    await settle()
    expect(events.some((e) => e.local)).toBe(true)
    expect(state()).toBe('ready')
    guard.close()
  })
  it('types a message again only when it never went in', async () => {
    for (const busy of [false, true]) {
      const { guard, events, feed } = open()
      await feed(page(''))
      guard.event('SessionStart')
      await settle()
      guard.ask('Check the footer')
      await feed(page('', 'Check the footer'))
      await vi.advanceTimersByTimeAsync(800)
      if (busy) {
        await feed(page('✻ Thinking… (1s · esc to interrupt)'))
      }
      await feed(page('● Done.'))
      await vi.advanceTimersByTimeAsync(20000)
      await feed(page('● Done. '))
      await settle()
      expect(events.filter((e) => e.lost).length).toBe(busy ? 0 : 1)
      expect(events.some((e) => e.local)).toBe(busy)
      guard.close()
    }
  })
  it('keeps waiting while words stand in the box or a question is open', async () => {
    const { guard, feed, state } = open()
    await feed(page(''))
    guard.event('SessionStart')
    await settle()
    guard.event('PermissionRequest')
    await feed('Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No')
    await settle()
    expect(state()).toBe('waiting')
    // Turned away with Escape: no hook says so, the box is simply back.
    await feed(page('⎿ Interrupted'))
    await settle()
    await settle()
    expect(state()).toBe('ready')
    guard.close()
  })
  it('does not end a turn a hook began before it was ever seen at work', async () => {
    const { guard, feed, state } = open()
    await feed(page(''))
    guard.event('SessionStart')
    await settle()
    guard.event('UserPromptSubmit')
    await vi.advanceTimersByTimeAsync(60000)
    expect(state()).toBe('busy')
    guard.close()
  })
})

describe('an offer of Claude under its empty prompt', () => {
  const tip =
    'Teach auto mode about your environment?\r\n\r\n❯ 1. Yes\r\n  2. Not now\r\n\r\nenter to confirm · esc to cancel'
  const rule = '─'.repeat(40)
  const open = async () => {
    vi.useFakeTimers()
    const states: (string | undefined)[] = []
    const keys: object[] = []
    const guard = programScreen(
      '',
      (e) => states.push(e.screenState),
      (k) => keys.push(k),
      () => false,
      () => {},
      'claude'
    )
    const show = async (below: string) => {
      guard.feed(Buffer.from(`\x1b[2J\x1b[HDone\r\n${rule}\r\n❯ \r\n${rule}\r\n${below}`))
      await vi.advanceTimersByTimeAsync(100)
    }
    await show('footer')
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2500)
    expect(states.at(-1)).toBe('ready')
    await show(tip)
    return { guard, states, keys, show }
  }
  afterEach(() => vi.useRealTimers())
  it('is the person’s: never closed by the app, messages go in once it is answered', async () => {
    const { guard, states, keys, show } = await open()
    expect([states.at(-1), keys]).toEqual(['waiting', []])
    expect(() => guard.ask('Go on')).toThrow()
    await vi.advanceTimersByTimeAsync(600000)
    expect([states.at(-1), keys]).toEqual(['waiting', []])
    await show('footer')
    await vi.advanceTimersByTimeAsync(5000)
    expect(states.at(-1)).toBe('ready')
    guard.ask('Go on')
    expect(JSON.stringify(keys)).toContain('Go on')
    guard.close()
  })
})

describe('a message typed on a busy computer', () => {
  const rule = '─'.repeat(40)
  const typed = async (echo: number) => {
    vi.useFakeTimers()
    const keys: string[] = []
    const reasons: string[] = []
    const guard = programScreen(
      '',
      () => {},
      (k) => keys.push(JSON.stringify(k)),
      () => false,
      (r) => reasons.push(r)
    )
    const show = (box: string) =>
      guard.feed(Buffer.from(`\x1b[2J\x1b[HDone\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\nfooter`))
    show('')
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2500)
    guard.ask('Go on with it')
    await vi.advanceTimersByTimeAsync(echo)
    show('Go on with it')
    await vi.advanceTimersByTimeAsync(1000)
    guard.close()
    return { keys, reasons }
  }
  afterEach(() => vi.useRealTimers())
  it('goes in once, however late the screen shows it', async () => {
    for (const echo of [100, 1500, 4000]) {
      const { keys, reasons } = await typed(echo)
      expect(keys.filter((k) => k.includes('\\r'))).toHaveLength(1)
      expect(reasons).not.toContain('quiet prompt not verified')
    }
  })
})

describe('a message in a Codex chat that begins like an answer is no question', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const line = '─'.repeat(60)
  const box = `${line}\r\n› Ask Codex to do anything\r\n${line}\r\n  GPT-6.2 Sol low · ~/garden`
  const said = (words: string, below: string) =>
    `${clear}\r\n› ${words}\r\n\r\n• All nine files are there.\r\n\r\n${below}`
  const states = async (screen: string) => {
    const seen: (string | undefined)[] = []
    const guard = programScreen(
      '',
      (e) => e.screenState && seen.push(e.screenState),
      () => {},
      () => false,
      () => {},
      'codex'
    )
    guard.feed(Buffer.from(`${clear}${box}`))
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(5000)
    guard.event('UserPromptSubmit')
    guard.feed(Buffer.from(screen))
    guard.event('Stop')
    await vi.advanceTimersByTimeAsync(60000)
    guard.close()
    return seen
  }
  it.each(['No swaps, the lists are fine. Go on.', 'Yes, go on', 'Allow both', 'Cancel the cake'])(
    '%s',
    async (words) => {
      const seen = await states(said(words, box))
      expect(seen).not.toContain('waiting')
      expect(seen.at(-1)).toBe('ready')
    }
  )
  it('a question of Codex itself still is one, also under such a message', async () => {
    const question =
      '  Would you like to run the following command?\r\n\r\n  $ npm test\r\n\r\n› 1. Yes, proceed (y)\r\n  2. No, and tell Codex what to do (esc)\r\n\r\n  Press enter to confirm or esc to cancel'
    for (const words of ['Yes, go on', 'Go on']) {
      expect((await states(said(words, question))).at(-1)).toBe('waiting')
    }
  })
})
