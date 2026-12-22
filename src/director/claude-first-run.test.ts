import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'

// What a new person's first Claude session shows after Director's sign in (`claude auth login`
// does not run Claude's own first-run screens). Seen on a clean GitHub runner, Claude Code 2.1.
const firstRun = [
  'Welcome to Claude Code v2.1.353',
  '',
  "Let's get started.",
  '',
  'Choose the text style that looks best with your terminal',
  'To change this later, run /theme',
  '',
  ' ❯ ✔ Auto (match terminal)',
  '     Dark mode',
  '     Light mode',
  '',
  'enter to continue · ctrl+t to disable highlighting'
].join('\r\n')

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it("tells a new person what Claude's first screen is and what to press", async () => {
  const asks: unknown[] = []
  const wrote: unknown[] = []
  const guard = programScreen(
    'Say hello',
    (e) => e.asks && asks.push(e.asks),
    (f) => wrote.push(f),
    () => false,
    () => undefined,
    'claude',
    true
  )
  guard.feed(Buffer.from(`\u001b[2J\u001b[H${firstRun}`))
  await vi.advanceTimersByTimeAsync(9000)
  expect(wrote).toEqual([])
  expect(asks).toEqual([expect.stringMatching(/first time.*Press Enter/i)])
})

const trust = [
  'Trust this folder?',
  '',
  '/tmp/demo/Everyday notes',
  '',
  'Files here can run code without asking.',
  'Learn more: https://code.claude.com/docs/en/permissions',
  '',
  ' ❯ No, exit',
  '   Yes, I trust this folder',
  '',
  'enter to confirm · esc to cancel'
].join('\r\n')

it('warns that Enter alone on the folder question closes Claude', async () => {
  const asks: unknown[] = []
  const guard = programScreen(
    'Say hello',
    (e) => e.asks && asks.push(e.asks),
    () => undefined,
    () => false,
    () => undefined,
    'claude',
    true
  )
  guard.feed(Buffer.from(`\u001b[2J\u001b[H${trust}`))
  await vi.advanceTimersByTimeAsync(9000)
  expect(asks).toEqual([expect.stringMatching(/Yes, I trust this folder.*down arrow.*No, exit/)])
})

it.each(['Yes, I trust this repository', 'Yes, I trust this repository and my home folder'])(
  'explains the repository question and does not answer it: %s',
  async (yes) => {
    const asks: unknown[] = []
    const wrote: unknown[] = []
    const guard = programScreen(
      'Say hello',
      (e) => e.asks && asks.push(e.asks),
      (f) => wrote.push(f),
      () => false,
      () => undefined,
      'claude',
      true
    )
    const screen = trust
      .replace('Trust this folder?', 'Trust this repository?')
      .replace('Yes, I trust this folder', yes)
    guard.feed(Buffer.from(`\u001b[2J\u001b[H${screen}`))
    await vi.advanceTimersByTimeAsync(9000)
    expect(wrote).toEqual([])
    expect(asks).toEqual([expect.stringMatching(/Yes, I trust this repository.*press Enter/)])
  }
)
