// A Codex that has just started draws what was typed far later than usual. The first task goes
// out by itself, once.
import { afterEach, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'

afterEach(() => vi.useRealTimers())

it.each([5000, 15000, 40000])('sends a first task once when drawn %i ms late', async (late) => {
  vi.useFakeTimers()
  const text = 'A synthetic long task. '.repeat(110).trimEnd()
  const sent: string[] = []
  const states: string[] = []
  let box = ''
  let pasted = ''
  let lost = 0
  let awake = Infinity
  const draw = () =>
    guard.feed(
      Buffer.from(
        `\x1b[?2004h\x1b[2J\x1b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n› ${box.match(/.{1,530}/g)?.join('\r\n  ') ?? ''}\r\n\r\n  GPT-6-Astra default · ~/demo`
      )
    )
  const guard = programScreen(
    '',
    (e) => {
      lost += e.lost ? 1 : 0
      if (e.screenState) {
        states.push(e.screenState)
      }
    },
    (frame) => {
      const data = (frame as { data?: string }).data
      if (!data) {
        return
      }
      // Its terminal keeps what is typed until the program reads it.
      setTimeout(
        () => {
          if (data === '\r') {
            sent.push(box)
            box = ''
            draw()
            guard.event('UserPromptSubmit', sent.at(-1))
          } else {
            const part = data.replace(/\x1b\[20[01]~/g, '')
            box += part
            pasted += part
            draw()
          }
        },
        Math.max(50, awake - Date.now())
      )
    },
    () => false,
    () => undefined,
    'codex',
    true
  )
  draw()
  await vi.advanceTimersByTimeAsync(3500)
  awake = Date.now() + late
  guard.ask(text)
  await vi.advanceTimersByTimeAsync(180000)
  expect(sent).toEqual([text])
  expect(pasted).toBe(text)
  expect(lost).toBe(0)
  expect(states).not.toContain('unsent')
  guard.close()
})
