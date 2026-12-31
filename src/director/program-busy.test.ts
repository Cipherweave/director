import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'
import { busyLine } from './terminal-dialog'

const busyReads = vi.hoisted(() => ({ count: 0 }))
vi.mock('./terminal-dialog', async (original) => {
  const real = await original<typeof import('./terminal-dialog')>()
  return {
    ...real,
    busyWatch: (text: () => string) =>
      real.busyWatch(() => {
        busyReads.count++
        return text()
      })
  }
})

const rule = '─'.repeat(40)
const idle = `> earlier reply\r\n${rule}\r\n❯ \r\n${rule}\r\n  ? for shortcuts`
const busy = `> earlier reply\r\n✻ Thinking… (12s · ↓ 1.2k tokens · esc to interrupt)\r\n${rule}\r\n❯ \r\n${rule}\r\n  ? for shortcuts`
const clear = '\u001b[2J\u001b[H'

describe('the line a program draws while a turn runs', () => {
  it('is found beside the prompt, for both programs', () => {
    expect(busyLine(busy.replaceAll('\r\n', '\n'))).toBe(true)
    expect(busyLine(`${rule}\n› \n${rule}\n• Working (5s • esc to interrupt)`)).toBe(true)
    expect(busyLine(idle.replaceAll('\r\n', '\n'))).toBe(false)
  })
  it('is not a reply that only talks about it', () => {
    const quoted = `Press esc to interrupt a turn.\nIt says "esc to interrupt" there.\n\n\n\n\n\n${rule}\n❯ \n${rule}`
    expect(busyLine(quoted)).toBe(false)
  })
})

describe('a session follows what its program shows', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  function open() {
    const states: string[] = []
    const guard = programScreen(
      '',
      (e) => e.screenState && states.push(e.screenState),
      () => undefined,
      () => false,
      () => undefined
    )
    const feed = async (text: string) => {
      guard.feed(Buffer.from(clear + text))
      await vi.advanceTimersByTimeAsync(50)
    }
    return { guard, states, feed }
  }
  it('shows a turn the program began by itself as working, and ready again when it ends', async () => {
    const { guard, states, feed } = open()
    await feed(idle)
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2100)
    expect(states.at(-1)).toBe('ready')
    // A helper finished and the program started answering: no prompt, no hook.
    await feed(busy)
    expect(states.at(-1)).toBe('busy')
    guard.event('Stop')
    await feed(idle)
    await vi.advanceTimersByTimeAsync(2100)
    expect(states.at(-1)).toBe('ready')
    guard.close()
  })
  it('reads the busy screen once when a known turn first shows its busy line', async () => {
    const { guard, states, feed } = open()
    try {
      await feed(idle)
      guard.event('SessionStart')
      await vi.advanceTimersByTimeAsync(2100)
      guard.event('UserPromptSubmit')
      busyReads.count = 0
      await feed(busy)
      expect(states.at(-1)).toBe('busy')
      expect(busyReads.count).toBe(1)
    } finally {
      guard.close()
    }
  })
  it('stays working through three minutes of silence in an open turn, whatever the screen shows', async () => {
    for (const screen of [busy, idle]) {
      const { guard, states, feed } = open()
      await feed(idle)
      guard.event('SessionStart')
      await vi.advanceTimersByTimeAsync(2100)
      guard.event('UserPromptSubmit')
      await feed(screen)
      const before = states.length
      await vi.advanceTimersByTimeAsync(3 * 60000)
      // Not one state change: nothing for a mark to flicker on.
      expect(states.slice(before)).toEqual([])
      expect(states.at(-1)).toBe('busy')
      guard.event('Stop')
      await feed(idle)
      await vi.advanceTimersByTimeAsync(2100)
      expect(states.at(-1)).toBe('ready')
      guard.close()
    }
  })
  it("does not read the agent's own words on screen as a dialog while it works", async () => {
    const { guard, states, feed } = open()
    await feed(idle)
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2100)
    guard.event('UserPromptSubmit')
    await feed(`Do you want to proceed? (y/n)\r\nEnter to confirm · Esc to cancel\r\n${busy}`)
    expect(states.at(-1)).toBe('busy')
    expect(states).not.toContain('waiting')
    // The program's own request for an answer still counts.
    guard.event('PermissionRequest')
    expect(states.at(-1)).toBe('waiting')
    guard.close()
  })
  it('ends a turn that was interrupted: the program reports idle and its busy line is gone', async () => {
    const { guard, states, feed } = open()
    await feed(idle)
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2100)
    guard.event('UserPromptSubmit')
    await feed(busy)
    guard.event('idle_prompt')
    expect(states.at(-1)).toBe('busy')
    await feed(idle)
    guard.event('idle_prompt')
    await vi.advanceTimersByTimeAsync(2100)
    expect(states.at(-1)).toBe('ready')
    guard.close()
  })
  it('still reports a lost signal for a session that never started a turn', async () => {
    const { guard, states, feed } = open()
    await feed(idle)
    await vi.advanceTimersByTimeAsync(31000)
    expect(states.at(-1)).toBe('missing')
    guard.close()
  })
  it('is not held working by a reply that leaves those words on the screen after the turn', async () => {
    const { guard, states, feed } = open()
    await feed(idle)
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2100)
    guard.event('UserPromptSubmit')
    await feed(busy)
    guard.event('Stop')
    // The program has not repainted yet: the old busy line is still there.
    await vi.advanceTimersByTimeAsync(2100)
    expect(states.at(-1)).not.toBe('busy')
    await feed(idle)
    await vi.advanceTimersByTimeAsync(2100)
    expect(states.at(-1)).toBe('ready')
    guard.close()
  })
})
