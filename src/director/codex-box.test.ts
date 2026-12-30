// The input box of the real Codex 0.160.0 and 0.180.0, read on 2026-12-27 in a terminal of 80 by 24
// that does not tell its colours: such is the one of an agent nobody looks at.
import { expect, it, vi } from 'vitest'
import { boxText } from './idle-prompt'
import { programScreen } from './program-screen'
import { terminalDialog } from './terminal-dialog'

const RULE = '─'.repeat(80)
const old = ` 
  >_ OpenAI Codex (v0.160.0)
     ~/demo

› Ask Codex to do anything

  gpt-6.2-sol default · ~/demo
  ← for agents · ? for shortcuts                       ⚠ 1 warning · f2 to view`
const framed = ` 
  >_ OpenAI Codex (v0.180.0)
     ~/demo
 
${RULE}
› Ask Codex to do anything
${RULE}
  GPT-6.2 Sol default · ~/demo
  ← for agents · ? for shortcuts                       ⚠ 1 warning · f2 to view`
const put = (screen: string, words: string) =>
  screen.replace('Ask Codex to do anything', words.replaceAll('\n', '\n  '))

it.each([
  ['0.160', old],
  ['0.180', framed]
])('reads the box of Codex %s', (_, screen) => {
  expect(boxText(put(screen, ''), 'codex')).toBe('')
  expect(boxText(put(screen, 'one\ntwo'), 'codex')).toBe('one\ntwo')
  expect(boxText(put(screen, RULE), 'codex')).toBe(RULE)
})

it('keeps an empty row between the lines as part of the words, and finds no box without its end', () => {
  expect(boxText(put(framed, 'one\n\ntwo'), 'codex')).toBe('one\n\ntwo')
  expect(boxText(framed.slice(0, framed.lastIndexOf(RULE)), 'codex')).toBeUndefined()
})

it('still knows the question about the folder in 0.180', () => {
  const asks = `  Folder access
  ~/demo

  Trust this folder? Codex can read, edit, and run files here, subject to your
  permission settings. Folder settings can run code automatically, even
  without a model request. Continue only if you trust these files. Your trust
  decision will be saved.

› 1. Trust and continue
  2. Back to Agent Command Center

  enter continue · esc back · ^c quit`
  expect(terminalDialog(asks)).toBe('codex folder trust')
})

it.each([
  ['0.160', old],
  ['0.180', framed]
])('gives Codex %s its first task by itself, once', async (_, screen) => {
  vi.useFakeTimers()
  const faint = put(screen, '\x1b[2mAsk Codex to do anything\x1b[22m')
  const draw = (text: string) =>
    guard.feed(Buffer.from(`\x1b[?2004h\x1b[2J\x1b[H${text.replaceAll('\n', '\r\n')}`))
  const typed: string[] = []
  const guard = programScreen(
    'MARKA one',
    () => undefined,
    (frame) => {
      const { data } = frame as { data?: string }
      if (data) {
        typed.push(data)
        setTimeout(
          () => draw(data === '\r' ? faint : put(screen, data.slice(6, -6))),
          20
        )
      }
    },
    () => false,
    () => undefined,
    'codex'
  )
  try {
    draw(faint)
    await vi.advanceTimersByTimeAsync(10000)
    expect(typed).toEqual(['\x1b[200~MARKA one\x1b[201~', '\r'])
  } finally {
    guard.close()
    vi.useRealTimers()
  }
})
