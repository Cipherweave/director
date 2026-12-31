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
    'codex'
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

/** Seen on 30 December: the computer stood still for 20 seconds, and this one hook never arrived. */
it('is ready again after a turn whose beginning no hook told', async () => {
  vi.useFakeTimers()
  let box = ''
  let lost = 0
  const states: string[] = []
  const draw = () =>
    guard.feed(
      Buffer.from(
        `\x1b[?2004h\x1b[2J\x1b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n› ${box}\r\n\r\n  GPT-6-Astra default · ~/demo`
      )
    )
  const guard = programScreen(
    '',
    (e) => {
      lost += e.lost ? 1 : 0
      if (e.screenState) states.push(e.screenState)
    },
    (frame) => {
      const data = (frame as { data?: string }).data
      if (!data) return
      box = data === '\r' ? '' : box + data.replace(/\x1b\[20[01]~/g, '')
      setTimeout(draw, 20)
    },
    () => false,
    () => undefined,
    'codex'
  )
  draw()
  await vi.advanceTimersByTimeAsync(3500)
  guard.ask('Write gold.txt')
  await vi.advanceTimersByTimeAsync(20000)
  for (const name of ['PreToolUse', 'PostToolUse', 'Stop']) {
    guard.event(name)
    await vi.advanceTimersByTimeAsync(1000)
  }
  await vi.advanceTimersByTimeAsync(5000)
  expect([states.at(-1), lost]).toEqual(['ready', 0])
  guard.ask('And silver.txt')
  await vi.advanceTimersByTimeAsync(1000)
  guard.event('UserPromptSubmit', 'And silver.txt')
  guard.event('Stop')
  await vi.advanceTimersByTimeAsync(60000)
  expect([states.at(-1), lost]).toEqual(['ready', 0])
  guard.close()
})
