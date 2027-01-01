// Behind a backslash Claude takes Enter as a new line and sends nothing (seen with Claude Code
// 2.1.358). Such a message stood as failed, went in without its backslash at the next Enter, and
// then stood in Chat a second time, because the app did not know it again.
import { afterEach, expect, it, vi } from 'vitest'
import type { Event } from './frame'
import { programScreen } from './program-screen'

const rule = '─'.repeat(60)
const page = (box: string) =>
  `\x1b[2J\x1b[H● Done.\r\n${rule}\r\n❯ ${box.replaceAll('\n', '\r\n  ')}\r\n${rule}\r\n  ? for shortcuts`
afterEach(() => vi.useRealTimers())

it.each(['do it\\', 'do it\\\\', 'do\nit\n\\', 'do it', 'do it\\ ', 'C:\\Users\\'])(
  '%j goes in at the first Enter, with every sign of it',
  async (words) => {
    vi.useFakeTimers()
    const log: string[] = []
    const went: string[] = []
    let box = ''
    const events: Event[] = []
    const guard = programScreen(
      '',
      (e) => events.push(e),
      (k) => {
        // As Claude does: the paste into its box, then Enter.
        const keys = String((k as { data?: string }).data ?? '')
        box += keys.replaceAll(/\x1b\[20[01]~|\r$/g, '')
        if (keys.endsWith('\r')) {
          if (box.endsWith('\\')) {
            box = `${box.slice(0, -1)}\n`
          } else {
            went.push(box.trim())
            box = ''
          }
        }
        setTimeout(() => {
          guard.feed(Buffer.from(page(box)))
          if (!box && went.length) {
            guard.event('UserPromptSubmit', went.at(-1))
          }
        }, 50)
      },
      () => false,
      (r) => log.push(r),
      'claude'
    )
    guard.feed(Buffer.from(page('')))
    guard.event('SessionStart')
    await vi.advanceTimersByTimeAsync(2500)
    guard.ask(words)
    await vi.advanceTimersByTimeAsync(60000)
    expect(went).toEqual([words.trim()])
    expect(log.filter((r) => /no UserPromptSubmit|again|refused/.test(r))).toEqual([])
    expect(events.filter((e) => e.screenState === 'unsent' || e.lost)).toEqual([])
    guard.close()
  }
)
