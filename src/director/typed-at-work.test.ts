// What the person sends while Claude works goes into its box at once. Only the program is a
// stand-in; the real one is asked in real-claude.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'
import type { Event } from './provider'
import type { CommandRow } from './unread'

const rule = '─'.repeat(60)
const typed = (text: string) => `\x1b[200~${text}\x1b[201~\r`
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

async function open(place?: () => Promise<void>) {
  const keys: string[] = []
  const sizes: unknown[] = []
  const events: Event[] = []
  const chat: { row: CommandRow; taken?: string } = { row: undefined }
  const guard = programScreen(
    '',
    (e) => events.push(e),
    (k) => ('data' in k ? keys.push(String(k.data)) : sizes.push(k)),
    () => false,
    () => {},
    'claude',
    false,
    { command: async () => chat.row, taken: async () => chat.taken, place }
  )
  let clock = 0
  const show = async (box: string, seconds = 0, above = '● Bash(npm test)') => {
    for (let i = 0; i <= seconds; i++) {
      const line = `✻ Thinking… (${clock++}s · esc to interrupt)`
      guard.feed(
        Buffer.from(`\x1b[2J\x1b[H${above}\r\n${line}\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\n  auto`)
      )
      await vi.advanceTimersByTimeAsync(i < seconds ? 1000 : 50)
    }
  }
  guard.feed(Buffer.from(`\x1b[2J\x1b[H● Hi\r\n${rule}\r\n❯ \r\n${rule}\r\n  auto`))
  guard.event('SessionStart')
  await vi.advanceTimersByTimeAsync(5000)
  guard.event('UserPromptSubmit', 'Start')
  await show('', 2)
  events.length = 0
  const states = () => events.flatMap((e) => (e.screenState ? [e.screenState] : []))
  return { guard, keys, events, show, states, chat, asked: () => sizes.length }
}

describe('while Claude works', () => {
  it('a message is typed at once and nothing on the map changes', async () => {
    const { guard, keys, show, states } = await open()
    guard.ask('Check the footer')
    expect(keys).toEqual([typed('Check the footer')])
    guard.event('UserPromptSubmit', 'Check the footer')
    await show('', 20)
    expect(keys).toHaveLength(1)
    expect(states().filter((s) => s !== 'busy')).toEqual([])
    guard.close()
  })
  it('nothing is typed before the length of the saved chat is known', async () => {
    let known = () => {}
    const { guard, keys, show } = await open(() => new Promise((done) => (known = done)))
    guard.ask('Check the footer')
    await show('', 3)
    expect(keys).toEqual([])
    known()
    await vi.advanceTimersByTimeAsync(1)
    expect(keys).toEqual([typed('Check the footer')])
    guard.close()
  })
  it('words of a helper or a status line are not taken for the row that says bypass', async () => {
    const { guard } = await open()
    const page = (below: string) =>
      Buffer.from(`\x1b[2J\x1b[H● Hi\r\n${rule}\r\n❯ \r\n${rule}\r\n${below}`)
    guard.feed(
      page('  my line: bypass permissions on Friday\r\n  ◯ helper  why bypass permissions on')
    )
    await vi.advanceTimersByTimeAsync(50)
    expect(guard.bypass()).toBe(false)
    guard.feed(page('  ⏵⏵ bypass permissions on (shift+tab to cycle)'))
    await vi.advanceTimersByTimeAsync(50)
    expect(guard.bypass()).toBe(true)
    guard.close()
  })
  it('a screen drawn row by row is no menu: words wait until the real one was there', async () => {
    const { guard, keys, events, show } = await open()
    guard.ask('/model')
    // A slow computer: the box is gone for a while, comes back, and only then the menu opens.
    for (let i = 0; i < 6; i++) {
      guard.feed(Buffer.from(`\x1b[2J\x1b[H● Bash(npm test)\r\n${'.'.repeat(i + 1)}`))
      await vi.advanceTimersByTimeAsync(200)
    }
    // In the app they wait then: the command itself is still on its way.
    expect(() => guard.ask('Go on')).toThrow()
    await show('', 1)
    expect([keys, events.some((e) => e.local)]).toEqual([[typed('/model')], false])
    guard.feed(Buffer.from('\x1b[2J\x1b[HSelect model\r\n❯ 1. Opus\r\n  2. Sonnet'))
    await vi.advanceTimersByTimeAsync(1500)
    expect(events.some((e) => e.local)).toBe(true)
    guard.close()
  })
  it('several go in, in order, each after the last was taken', async () => {
    const { guard, keys } = await open()
    guard.ask('one')
    expect(() => guard.ask('two')).toThrow()
    guard.event('UserPromptSubmit', 'one')
    guard.ask('two')
    expect(keys).toEqual([typed('one'), typed('two')])
    guard.close()
  })
  it('a text that stays in the box gets one more Enter and is never typed again', async () => {
    const { guard, keys, show } = await open()
    guard.ask('Check the footer')
    await show('Check the footer', 12)
    expect(keys).toEqual([typed('Check the footer'), '\r'])
    guard.close()
  })
  it.each(['its row stands in the saved chat', 'a new conversation begins'])(
    'after a command the way is free once %s, however often Claude draws before that',
    async (how) => {
      const { guard, keys, events, show, chat } = await open()
      guard.ask('/clear')
      await show('', 15)
      expect(events.some((e) => e.local)).toBe(false)
      expect(() => guard.ask('Go on')).toThrow()
      if (how.startsWith('its')) {
        chat.row = 'ran'
      } else {
        guard.event('SessionStart')
      }
      await show('', 2)
      expect(events.some((e) => e.local)).toBe(true)
      guard.ask('Go on')
      await vi.advanceTimersByTimeAsync(100)
      expect(keys).toEqual([typed('/clear'), typed('Go on')])
      guard.close()
    }
  )
  it('a menu that comes late is never answered, and one half drawn screen is no menu', async () => {
    const { guard, keys, events, show } = await open()
    const menu = '\x1b[2J\x1b[HSelect model\r\n❯ 1. Opus\r\n  2. Sonnet'
    guard.ask('/model')
    await show('', 5)
    guard.feed(Buffer.from('\x1b[2J\x1b[H● Bash(npm test)'))
    await vi.advanceTimersByTimeAsync(50)
    await show('', 3)
    expect(events.some((e) => e.local)).toBe(false)
    guard.feed(Buffer.from(menu))
    await vi.advanceTimersByTimeAsync(3000)
    expect(events.some((e) => e.local)).toBe(true)
    guard.ask('Go on')
    await vi.advanceTimersByTimeAsync(3000)
    expect(events.filter((e) => e.lost)).toEqual([{ lost: 'once', covered: true }])
    expect(keys).toEqual([typed('/model')])
    guard.close()
  })
  it('a menu that stands over an empty box holds the words too', async () => {
    const { guard, keys, events, show } = await open()
    const menu =
      'Select model\r\n❯ 4. Sonnet ✔\r\n\r\n  ↑/↓ to navigate · enter to save · esc to\r\n  cancel'
    guard.ask('/model')
    const box = `${rule}\r\n❯ \r\n${rule}\r\n  auto`
    guard.feed(Buffer.from(`\x1b[2J\x1b[H● Hi\r\n${rule}\r\n  ${menu}\r\n\r\n${box}`))
    await vi.advanceTimersByTimeAsync(3000)
    expect(events.some((e) => e.local)).toBe(true)
    guard.ask('Go on')
    await vi.advanceTimersByTimeAsync(3000)
    expect(events.filter((e) => e.lost)).toEqual([{ lost: 'once', covered: true }])
    expect(keys).toEqual([typed('/model')])
    await show('')
    expect(events.at(-1)).toEqual({ covered: false })
    guard.close()
  })
  it('a command Claude keeps until its turn is over holds what follows for as long', async () => {
    const { guard, events, show, chat } = await open()
    guard.ask('/memory')
    chat.row = 'waits'
    await show('', 200)
    expect(events.filter((e) => e.local || e.screenState === 'unsent')).toEqual([])
    chat.row = 'ran'
    await show('', 2)
    expect(events.some((e) => e.local)).toBe(true)
    guard.close()
  })
  it('a command that leaves neither a row nor a menu ends once Claude drew anew long after it', async () => {
    const { guard, events, show } = await open()
    guard.ask('/mcp')
    await show('', 19)
    expect(events.some((e) => e.local)).toBe(false)
    // It stands still: nobody knows.
    await vi.advanceTimersByTimeAsync(60000)
    expect(events.some((e) => e.local)).toBe(false)
    await show('', 6)
    expect(events.some((e) => e.local)).toBe(true)
    guard.close()
  })
  it('nothing is typed, and no Enter pressed, once a question is open', async () => {
    const { guard, keys, show } = await open()
    guard.ask('Check the footer')
    guard.event('PermissionRequest')
    await show('Check the footer', 60)
    expect(keys).toHaveLength(1)
    expect(() => guard.ask('And the header')).toThrow()
    expect(keys).toHaveLength(1)
    guard.close()
  })
  it('a menu the person opened makes it wait, and it says so until the box is back', async () => {
    const { guard, keys, events, show } = await open()
    guard.feed(Buffer.from('\x1b[2J\x1b[HSelect model\r\n❯ 1. Opus\r\n  2. Sonnet'))
    await vi.advanceTimersByTimeAsync(50)
    guard.ask('Check the footer')
    await vi.advanceTimersByTimeAsync(2000)
    expect(keys).toEqual([])
    expect(events.filter((e) => e.lost)).toEqual([{ lost: 'once', covered: true }])
    await show('')
    expect(events.at(-1)?.covered ?? events.find((e) => e.covered === false)?.covered).toBe(false)
    guard.ask('Check the footer')
    expect(keys).toEqual([typed('Check the footer')])
    guard.close()
  })
})

describe('a command typed in Terminal is followed like one sent from Chat', () => {
  const press = (guard: Awaited<ReturnType<typeof open>>['guard'], text: string) =>
    // eslint-disable-next-line no-control-regex -- Why: Alt+Enter is one key.
    text.split(/(\x1b\r|.)/s).forEach((k) => k && guard.send({ action: 'input', text: k }))
  const menu = '\x1b[2J\x1b[HSelect model\r\n❯ 1. Opus\r\n  2. Sonnet'
  const ours = (keys: string[]) => keys.filter((k) => k.includes('Go on'))

  it('nothing is typed before its menu is drawn, nor into it, and nothing is lost', async () => {
    const { guard, keys, events, show } = await open()
    press(guard, '/model\r')
    guard.ask('Go on')
    await show('', 4)
    expect(ours(keys)).toEqual([])
    expect(events.filter((e) => e.lost || e.local)).toEqual([{ lost: 'once', covered: true }])
    guard.feed(Buffer.from(menu))
    await vi.advanceTimersByTimeAsync(3000)
    expect([ours(keys), events.some((e) => e.covered === false)]).toEqual([[], false])
    await show('', 1)
    expect(events.some((e) => e.covered === false)).toBe(true)
    guard.ask('Go on')
    await vi.advanceTimersByTimeAsync(100)
    expect(ours(keys)).toEqual([typed('Go on')])
    guard.close()
  })
  it('one on its way in as the menu is certain waits too, and is not said to be sent', async () => {
    const { guard, keys, events, show, chat } = await open()
    press(guard, '/model\r')
    await show('', 1)
    guard.ask('Go on')
    chat.row = 'ran'
    guard.feed(Buffer.from(menu))
    await vi.advanceTimersByTimeAsync(3000)
    expect(ours(keys)).toEqual([])
    expect(events.filter((e) => e.lost || e.local)).toEqual([{ lost: 'once', covered: true }])
    guard.close()
  })
  it('one from Chat is still a command though other words went in before it was typed', async () => {
    let known = () => {}
    const { guard, keys, show } = await open(() => new Promise((done) => (known = done)))
    guard.ask('/model')
    guard.event('UserPromptSubmit', 'Fix the roof')
    known()
    await show('', 2)
    expect(keys).toEqual([typed('/model')])
    guard.event('UserPromptSubmit', '/model')
    guard.feed(Buffer.from(`\x1b[2J\x1b[H● Hi\r\n${rule}\r\n❯ \r\n${rule}\r\n  auto`))
    guard.close()
  })
  it('its row in the saved chat, or an own prompt of it, sets the way free', async () => {
    for (const how of ['row', 'prompt']) {
      const { guard, keys, show, chat } = await open()
      await show('/check')
      press(guard, '/check\r')
      if (how === 'row') {
        chat.row = 'ran'
        await show('', 1)
      } else {
        guard.event('UserPromptSubmit', '/check')
        await show('')
      }
      guard.ask('Go on')
      await vi.advanceTimersByTimeAsync(100)
      expect(ours(keys)).toEqual([typed('Go on')])
      guard.close()
    }
  })
  it.each([
    ['plain words', 'and the header, and/or the footer\r'],
    ['Enter in an empty box', '\r'],
    ['a new line', 'one\x1b\r']
  ])('%s hold nothing', async (_, text) => {
    const { guard, keys, show } = await open()
    press(guard, text)
    await show('')
    guard.ask('Go on')
    expect(ours(keys)).toHaveLength(1)
    guard.close()
  })
  it.each(['at work', 'at rest'])(
    'nothing is typed over words just begun there before Claude has drawn them, %s',
    async (when) => {
      const { guard, keys, events, show } = await open()
      const rest = (box: string) =>
        guard.feed(Buffer.from(`\x1b[2J\x1b[H● Hi\r\n${rule}\r\n❯ ${box}\r\n${rule}\r\n  auto`))
      if (when === 'at rest') {
        guard.event('Stop')
        rest('')
        await vi.advanceTimersByTimeAsync(5000)
      }
      press(guard, 'del')
      guard.ask('Go on')
      // A computer with too much to do: however long that takes.
      await vi.advanceTimersByTimeAsync(20000)
      expect(ours(keys)).toEqual([])
      expect(events.filter((e) => e.lost)).toEqual([{ lost: 'once', covered: true }])
      await (when === 'at work' ? show('del') : rest('del'))
      await vi.advanceTimersByTimeAsync(100)
      expect(events.some((e) => e.covered === false)).toBe(true)
      guard.ask('Go on')
      expect(ours(keys)).toEqual([`\x13${typed('Go on')}`])
      guard.close()
    }
  )
  it('a screen drawn after the key but without it: the words are put aside all the same', async () => {
    const { guard, keys, show } = await open()
    press(guard, 'half')
    await show('')
    guard.ask('Go on')
    expect(ours(keys)).toEqual([`\x13${typed('Go on')}`])
    guard.close()
  })
  it('a key that changes nothing holds a message until Claude, asked to draw, has drawn', async () => {
    const { guard, asked, events, show } = await open()
    press(guard, '\x7f')
    guard.ask('Go on')
    await vi.advanceTimersByTimeAsync(20000)
    expect(events.filter((e) => e.lost)).toEqual([{ lost: 'once', covered: true }])
    expect(asked()).toBeGreaterThan(0)
    await show('')
    await vi.advanceTimersByTimeAsync(100)
    expect(events.some((e) => e.covered === false)).toBe(true)
    guard.close()
  })
  it('a paste with a tab in it is plain words, one with a command in it is a command', async () => {
    for (const text of ['all:\n\tmake it', '/model']) {
      const { guard, keys, show } = await open()
      guard.send({ action: 'input', text: `\x1b[200~${text}\x1b[201~` })
      await show(text === '/model' ? text : '[Pasted text #1 +2 lines]')
      press(guard, '\r')
      await show('')
      guard.ask('Go on')
      expect(ours(keys)).toHaveLength(text === '/model' ? 0 : 1)
      guard.close()
    }
  })
  it('words nobody can be sure of hold until Claude says that it has them', async () => {
    const { guard, keys, show } = await open()
    press(guard, 'Fixx\x7f it')
    await show('Fix it')
    press(guard, '\r')
    guard.ask('Go on')
    await vi.advanceTimersByTimeAsync(500)
    expect(ours(keys)).toEqual([])
    guard.event('UserPromptSubmit', 'Fix it')
    await show('')
    await vi.advanceTimersByTimeAsync(100)
    expect(ours(keys)).toHaveLength(1)
    guard.close()
  })
  it.each(['Chat', 'Terminal'])(
    'a turn that something else began says nothing of a command from %s',
    async (from) => {
      const { guard, keys, show } = await open()
      if (from === 'Chat') {
        guard.ask('/model')
      } else {
        press(guard, '/model\r')
      }
      guard.event('UserPromptSubmit', '<task-notification>helper done</task-notification>')
      await show('', 1)
      if (from === 'Chat') {
        // Its own message is still on its way.
        expect(() => guard.ask('Go on')).toThrow()
      } else {
        guard.ask('Go on')
      }
      await show('', 3)
      expect(ours(keys)).toEqual([])
      guard.close()
    }
  )
})

describe('/compact holds no words for long', () => {
  it.each(['Chat', 'Terminal'])(
    'from %s at work: Claude keeps it and what follows',
    async (from) => {
      const { guard, keys, show, chat } = await open()
      if (from === 'Chat') {
        guard.ask('/compact')
      } else {
        await show('/compact')
        guard.send({ action: 'input', text: '\r' })
      }
      chat.row = 'ran'
      await show('', 2)
      guard.ask('Go on')
      await vi.advanceTimersByTimeAsync(100)
      expect(keys.at(-1)).toBe(typed('Go on'))
      guard.close()
    }
  )
  it('at rest: once it runs', async () => {
    const { guard, keys, show } = await open()
    guard.event('Stop')
    guard.feed(Buffer.from(`\x1b[2J\x1b[H● Hi\r\n${rule}\r\n❯ \r\n${rule}\r\n  auto`))
    await vi.advanceTimersByTimeAsync(5000)
    guard.ask('/compact')
    expect(() => guard.ask('Go on')).toThrow()
    // It runs before anybody looked.
    await show('', 2, '● Hi')
    guard.ask('Go on')
    await vi.advanceTimersByTimeAsync(100)
    expect(keys.at(-1)).toBe(typed('Go on'))
    guard.close()
  })
})

it('words that Claude’s own queue shows are in, though no hook says so', async () => {
  const { guard, events, show, chat, keys } = await open()
  guard.ask('Check the footer')
  chat.taken = 'Check the footer'
  await show('', 1)
  expect(events.filter((e) => e.user || e.lost || e.local)).toEqual([
    { user: 'Check the footer', early: true }
  ])
  chat.taken = undefined
  guard.ask('Go on')
  expect(keys.at(-1)).toBe(typed('Go on'))
  guard.close()
})
it('words that left the box at work with no word of Claude are not said to be delivered', async () => {
  const { guard, events, show } = await open()
  guard.ask('Check the footer')
  await show('', 12)
  expect(events.filter((e) => e.lost || e.local)).toEqual([{ lost: 'again' }])
  guard.close()
})
