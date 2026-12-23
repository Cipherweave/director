import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { codexSubmission } from './codex-submit'
import { usageScreen } from './usage-screen'
import { programScreen } from './program-screen'

// A Codex 0.160-style composer: input is accepted before its partial and full repaints.
function terminal(receipt = (text: string) => text) {
  const parser = usageScreen()
  parser.resize(540, 100)
  let box = ''
  const received: string[] = []
  const states: string[] = []
  const confirmed: boolean[] = []
  let submission: ReturnType<typeof codexSubmission>
  const feed = (ansi: string) => parser.feed(Buffer.from(ansi), () => submission?.inspect())
  function draw(text = box) {
    const lines = text.split('\n').flatMap((line) => line.match(/.{1,536}/gu) ?? [''])
    feed(
      `\x1b[?2004h\x1b[2J\x1b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n› ${lines.join('\r\n  ')}\r\n\r\n  GPT-6-Astra default · ~/demo`
    )
  }
  submission = codexSubmission(
    parser,
    (frame) => {
      const data = (frame as { data?: string }).data
      if (data === '\r') {
        received.push(receipt(box))
        box = ''
        draw()
        confirmed.push(submission.confirm(received.at(-1)))
      } else if (data) {
        box += data.startsWith('\x1b[200~') ? data.slice(6, -6) : data
        const accepted = box
        setTimeout(() => draw(accepted.slice(0, 70)), 5)
        setTimeout(() => draw(accepted), 20)
        setTimeout(() => feed('\x1b[1;1H'), 35)
        setTimeout(() => draw(accepted.slice(0, 90)), 40)
        setTimeout(() => draw(accepted), 90)
      }
    },
    () => true,
    (state) => states.push(state),
    () => undefined,
    () => undefined
  )
  return { parser, submission, received, states, confirmed, draw, box: () => box }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('delivers a whole long first task once through partial repaints and cursor moves', async () => {
  const t = terminal()
  const text = `${'Inspect this synthetic item. '.repeat(70).trimEnd()}\n\nWhen it is finished: report the result.`
  try {
    t.draw()
    await vi.advanceTimersByTimeAsync(50)
    t.submission.start(text)
    await vi.advanceTimersByTimeAsync(8000)
    expect(t.received).toEqual([text])
    expect(t.box()).toBe('')
  } finally {
    t.submission.clear()
    t.parser.dispose()
  }
})

it('continues only its exact partial draft on retry, and refuses fresh typing over it', async () => {
  const t = terminal()
  const text = 'A synthetic long task. '.repeat(100).trimEnd()
  try {
    t.draw()
    await vi.advanceTimersByTimeAsync(50)
    t.submission.start(text)
    await vi.advanceTimersByTimeAsync(25)
    t.submission.fail('test interruption', false)
    await vi.advanceTimersByTimeAsync(100)
    expect(t.box()).toHaveLength(480)
    expect(t.submission.failed()).toEqual({ ours: true, sent: false })
    expect(() => t.submission.start(text)).toThrow()
    t.submission.retry()
    await vi.advanceTimersByTimeAsync(8000)
    expect(t.received).toEqual([text])
  } finally {
    t.submission.clear()
    t.parser.dispose()
  }
})

it('never types over existing human words or continues after human input', async () => {
  const t = terminal()
  try {
    t.draw('My own draft')
    await vi.advanceTimersByTimeAsync(50)
    expect(() => t.submission.start('Task text')).toThrow()
    expect(t.received).toEqual([])
    t.draw()
    await vi.advanceTimersByTimeAsync(50)
    t.submission.start('A synthetic long task. '.repeat(100).trimEnd())
    await vi.advanceTimersByTimeAsync(25)
    t.submission.fail('manual terminal input', true, true)
    await vi.advanceTimersByTimeAsync(500)
    expect(() => t.submission.retry()).toThrow()
    expect(t.received).toEqual([])
  } finally {
    t.submission.clear()
    t.parser.dispose()
  }
})

it('checks the actual submitted prompt and refuses to retry a different receipt', async () => {
  const t = terminal((text) => text.slice(0, 480))
  try {
    t.draw()
    await vi.advanceTimersByTimeAsync(50)
    t.submission.start('A synthetic long task. '.repeat(100).trimEnd())
    await vi.advanceTimersByTimeAsync(8000)
    expect(t.confirmed).toEqual([false])
    expect(t.states.at(-1)).toBe('unsent')
    expect(() => t.submission.retry()).toThrow()
    expect(t.received).toHaveLength(1)
  } finally {
    t.submission.clear()
    t.parser.dispose()
  }
})

function startingTerminal(text: string, delay: number) {
  let box = ''
  let cols = 80
  const received: string[] = []
  const records: string[] = []
  let finish: () => void = () => undefined
  const done = new Promise<void>((resolve) => {
    finish = resolve
  })
  const guard = programScreen(
    text,
    () => undefined,
    (frame) => {
      const f = frame as { data?: string; cols?: number }
      if (f.cols) {
        cols = f.cols
      }
      if (f.data === '\r') {
        received.push(box)
        guard.event('UserPromptSubmit', box)
        box = ''
        draw()
        finish()
      } else if (f.data) {
        box += f.data.startsWith('\x1b[200~') ? f.data.slice(6, -6) : f.data
        const accepted = box
        setTimeout(() => draw(accepted.slice(0, 70)), 5)
        setTimeout(() => draw(accepted), 20)
        setTimeout(() => guard.feed(Buffer.from('\x1b[1;1H')), 35)
        setTimeout(() => draw(accepted.slice(0, 90)), 40)
        setTimeout(() => draw(accepted), 90)
      }
    },
    () => false,
    (reason) => records.push(reason),
    'codex',
    true
  )
  function draw(text = box) {
    const rows = text.split('\n').flatMap((line) => {
      const result: string[] = []
      for (let i = 0; i < line.length; i += cols - 4) {
        result.push(line.slice(i, i + cols - 4))
      }
      return result.length ? result : ['']
    })
    guard.feed(
      Buffer.from(
        `\x1b[?2004h\x1b[2J\x1b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n› ${rows.join('\r\n  ')}\r\n\r\n  GPT-6-Astra default · ~/demo`
      )
    )
  }
  setTimeout(() => draw(), delay)
  return { guard, done, received, records }
}

it('delivers thirty slow first starts through programScreen, three at a time, whole and once', async () => {
  vi.useRealTimers()
  for (let batch = 0; batch < 10; batch++) {
    const group = Array.from({ length: 3 }, (_, i) => {
      const text = `Synthetic task ${batch * 3 + i}: ${'Check this item. '.repeat(125).trimEnd()}\n\nWhen it is finished: report the result.`
      return { t: startingTerminal(text, 125 + i * 25), text }
    })
    const block =
      batch === 3 || batch === 7
        ? setTimeout(() => {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
          }, 3300)
        : undefined
    try {
      await Promise.all(group.map(({ t }) => t.done))
      // Let any erroneous repeated Enter or queued paste show up too.
      await new Promise((resolve) => setTimeout(resolve, 150))
      for (const { t, text } of group) {
        expect(t.received).toEqual([text])
        expect(t.records.filter((r) => r === 'whole submitted prompt confirmed')).toHaveLength(1)
      }
    } finally {
      clearTimeout(block)
      for (const { t } of group) {
        t.guard.close()
      }
    }
  }
}, 90000)
