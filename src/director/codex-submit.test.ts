import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { codexSubmission } from './codex-submit'
import { usageScreen } from './usage-screen'
import { programScreen } from './program-screen'

// A Codex 0.160-style composer: input is accepted before its partial and full repaints.
function terminal(receipt = (text: string) => text, frame = '') {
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
      `\x1b[?2004h\x1b[2J\x1b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n${frame && `${frame}\r\n`}› ${lines.join('\r\n  ')}\r\n${frame}\r\n  GPT-6-Astra default · ~/demo`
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

it('gives a text of more rows than a box can show in one piece, proven by its length', async () => {
  // As the real Codex does: a big paste is one word in the box, and is sent whole.
  const text = `${Array.from({ length: 700 }, (_, i) => `row ${i} \u{1F600}`).join('\n')}\nend`
  const seen = (count: number) => {
    const parser = usageScreen()
    parser.resize(80, 24)
    const sent: string[] = []
    const states: string[] = []
    const draw = (words: string) =>
      parser.feed(
        Buffer.from(`\x1b[?2004h\x1b[2J\x1b[H>_ Codex\r\n\r\n› ${words}\r\n\r\n  GPT`),
        () => submission.inspect()
      )
    const submission: ReturnType<typeof codexSubmission> = codexSubmission(
      parser,
      (frame) => {
        const { data } = frame as { data?: string }
        if (data) {
          sent.push(data)
          draw(data === '\r' ? '' : `[Pasted Content ${count} chars]`)
        }
      },
      () => true,
      (state) => states.push(state),
      () => undefined,
      () => undefined
    )
    return { parser, submission, sent, states, draw }
  }
  const whole = Array.from(text).length
  for (const [count, keys] of [
    [whole, [`\x1b[200~${text}\x1b[201~`, '\r']],
    [whole - 1, [`\x1b[200~${text}\x1b[201~`]]
  ] as const) {
    const t = seen(count)
    t.draw('')
    await vi.advanceTimersByTimeAsync(50)
    t.submission.start(text)
    await vi.advanceTimersByTimeAsync(5000)
    expect(t.sent).toEqual(keys)
    expect(t.parser.size()).toEqual([80, 24])
    if (count === whole) {
      expect(t.submission.confirm(text)).toBe(true)
    }
    t.submission.clear()
    t.parser.dispose()
  }
})

// Codex 0.180 draws a line above and under its box where the terminal does not tell its colours.
it.each([
  ['0.160', ''],
  ['0.180', '─'.repeat(540)]
])(
  'delivers rows that are empty, end in spaces or look like a frame, once (%s)',
  async (_, frame) => {
    const row = 'This row says nothing. '
    for (const text of [
      `${row.repeat(40)}\n\nthe last`,
      `${row}\n${row}  \n\n\n${row.repeat(60)}\nend`,
      `a drawing\n${'─'.repeat(200)}\n› 1. not a choice\n${'─'.repeat(200)}\n\nend`
    ]) {
      const t = terminal(undefined, frame)
      try {
        t.draw()
        await vi.advanceTimersByTimeAsync(50)
        t.submission.start(text)
        await vi.advanceTimersByTimeAsync(8000)
        expect(t.received).toEqual([text])
        expect(t.confirmed).toEqual([true])
        expect(t.box()).toBe('')
      } finally {
        t.submission.clear()
        t.parser.dispose()
      }
    }
  }
)

it('pastes a long text only once Codex has drawn itself at the new size, or after a second', async () => {
  for (const draws of [300, Infinity]) {
    const parser = usageScreen()
    parser.resize(80, 24)
    const draw = (row: number) =>
      parser.feed(
        Buffer.from(`\x1b[?2004h\x1b[2J\x1b[${row};1H› \r\n\r\n  ~/demo`),
        () => undefined
      )
    const wrote: [string, number][] = []
    const start = Date.now()
    const note = (what: string) => wrote.push([what, Date.now() - start])
    const submission = codexSubmission(
      parser,
      (frame) => {
        if ('data' in frame) {
          note('paste')
        } else if (!wrote.length) {
          note('size')
          setTimeout(() => draw(98), draws === Infinity ? 1e6 : draws)
        }
      },
      () => true,
      () => undefined,
      () => undefined,
      () => undefined
    )
    draw(20)
    await vi.advanceTimersByTimeAsync(50)
    submission.start('A synthetic long task. '.repeat(100).trimEnd())
    await vi.advanceTimersByTimeAsync(2000)
    expect(wrote.map(([what]) => what)).toEqual(['size', 'paste'])
    const waited = wrote[1][1] - wrote[0][1]
    expect(waited).toBeGreaterThanOrEqual(draws === Infinity ? 1000 : 300)
    expect(waited).toBeLessThan(draws === Infinity ? 1300 : 600)
    submission.clear()
    parser.dispose()
  }
})

it.each([
  ['pastes once, however often the empty box is drawn', 'none', 1],
  ['types nothing after a key of a person', 'key', 0],
  ['types nothing once something else has begun', 'busy', 0]
])('while Codex draws itself at the new size it %s', async (_, happens, pastes) => {
  const parser = usageScreen()
  parser.resize(80, 24)
  let free = true
  let data = 0
  const submission = codexSubmission(
    parser,
    (frame) => void (data += 'data' in frame ? 1 : 0),
    () => free,
    () => undefined,
    () => undefined,
    () => undefined
  )
  const draw = (row: number) =>
    parser.feed(Buffer.from(`\x1b[?2004h\x1b[2J\x1b[${row};1H› \r\n\r\n  ~/demo`), () =>
      submission.inspect()
    )
  draw(20)
  await vi.advanceTimersByTimeAsync(50)
  submission.start('A synthetic long task. '.repeat(100).trimEnd())
  for (let i = 0; i < 6; i++) {
    draw(20)
    await vi.advanceTimersByTimeAsync(60)
  }
  expect(data).toBe(0)
  if (happens === 'key') {
    submission.fail('manual terminal input', true, true)
  }
  free = happens !== 'busy'
  draw(98)
  // The box stays empty from then on: a second paste would have no reason.
  await vi.advanceTimersByTimeAsync(3000)
  expect(data).toBe(pastes)
  submission.clear()
  parser.dispose()
})

// Measured with 0.180 on a busy computer: its turn is told 12 to over 60 seconds after Enter.
it.each([
  ['taken', ''],
  ['still in the box as we typed it', 'a short one']
])('after Enter a message that is %s waits for the slow turn, not for ever', async (_, left) => {
  const t = entered(left)
  await vi.advanceTimersByTimeAsync(179000)
  expect(t.states).toEqual(['sending'])
  expect(t.enters()).toBe(1)
  await vi.advanceTimersByTimeAsync(3000)
  expect(t.states).toEqual(['sending', 'unsent'])
  // Only while the box still shows exactly our words was the Enter lost: then it is pressed again.
  if (left) t.retry()
  else expect(() => t.retry()).toThrow()
  await vi.advanceTimersByTimeAsync(3000)
  expect(t.enters()).toBe(left ? 2 : 1)
  t.close()
})

it('a new size does not end the wait for a slow turn, and is taken once our words were seen', async () => {
  const t = entered('a short one')
  let taken = 0
  await vi.advanceTimersByTimeAsync(3000)
  t.resized(() => taken++)
  await vi.advanceTimersByTimeAsync(5000)
  expect(taken).toBe(0)
  await vi.advanceTimersByTimeAsync(3000)
  expect(taken).toBe(1)
  t.resized(() => taken++)
  expect(taken).toBe(2)
  await vi.advanceTimersByTimeAsync(45000)
  expect(t.states).toEqual(['sending'])
  expect(t.enters()).toBe(1)
  t.close()
})

it('waits for a late receipt on the real Codex hook screen even while typing is vetoed', async () => {
  // Codex 0.180 shows the submitted draft above the status, and a dim hint in the composer.
  const hook = [
    '\x1b[2m› \x1b[0ma short one',
    '',
    '\x1b[2m• Working (10s • esc to interrupt) · Running hook (10s)\x1b[0m',
    '',
    '› \x1b[2mAsk Codex to do anything\x1b[0m',
    '',
    '  GPT-6.2 Sol default · ~/demo'
  ].join('\r\n')
  const t = entered('', hook)
  await vi.advanceTimersByTimeAsync(11000)
  expect(t.states).toEqual(['sending'])
  expect(t.enters()).toBe(1)
  expect(t.confirm('a short one')).toBe(true)
  await vi.advanceTimersByTimeAsync(180000)
  expect(t.states).toEqual(['sending'])
  t.close()
})

/** A message was typed and Enter pressed: `left` stands in the box from then on. */
function entered(left: string, hook?: string) {
  const parser = usageScreen()
  parser.resize(80, 24)
  const draw = (box: string, afterEnter = false) => {
    const screen = (afterEnter && hook) || `› ${box}\r\n\r\n  ~/demo`
    parser.feed(Buffer.from(`\x1b[?2004h\x1b[2J\x1b[16;1H${screen}`), () => submission.inspect())
  }
  const states: string[] = []
  let enters = 0
  const submission = codexSubmission(
    parser,
    (frame) => {
      const { data } = frame as { data: string }
      enters += data === '\r' ? 1 : 0
      draw(data === '\r' ? left : 'a short one', data === '\r')
    },
    // An unread repaint or a concurrent hook can temporarily veto keystrokes.
    () => !enters || !hook,
    // Said again at Enter: only a change counts here.
    (state) => state !== states.at(-1) && states.push(state),
    () => undefined,
    () => undefined
  )
  draw('')
  setTimeout(() => submission.start('a short one'), 50)
  return {
    states,
    enters: () => enters,
    resized: submission.resized,
    confirm: submission.confirm,
    retry: submission.retry,
    close() {
      submission.clear()
      parser.dispose()
    }
  }
}

it('sees words of a person in the framed box, and types nothing over them', async () => {
  const t = terminal(undefined, '─'.repeat(540))
  try {
    t.draw('half typed')
    await vi.advanceTimersByTimeAsync(50)
    expect(() => t.submission.start('ours')).toThrow()
    t.draw('\n\nthird row')
    await vi.advanceTimersByTimeAsync(50)
    expect(() => t.submission.start('ours')).toThrow()
    expect(t.received).toEqual([])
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
    'codex'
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

it('sends a short message only once Codex shows it, however late, and never in one burst', async () => {
  const parser = usageScreen()
  parser.resize(80, 24)
  const draw = (box: string) =>
    parser.feed(Buffer.from(`\x1b[?2004h\x1b[2J\x1b[20;1H› ${box}\r\n\r\n  ~/demo`), () =>
      submission.inspect()
    )
  const sent: string[] = []
  const submission = codexSubmission(
    parser,
    (frame) => void sent.push((frame as { data: string }).data),
    () => true,
    () => undefined,
    () => undefined,
    () => undefined
  )
  draw('')
  await vi.advanceTimersByTimeAsync(50)
  submission.start('a short one')
  // Busy: it reads nothing for eight seconds. An Enter now would only add a row to the text.
  await vi.advanceTimersByTimeAsync(8000)
  expect(sent).toEqual(['\x1b[200~a short one\x1b[201~'])
  draw('a short one')
  await vi.advanceTimersByTimeAsync(400)
  expect(sent).toEqual(['\x1b[200~a short one\x1b[201~', '\r'])
  submission.clear()
  parser.dispose()
})

it('sends no Enter after a command when something comes up before it', async () => {
  for (const reason of ['question during submit', 'hook during submit']) {
    const t = terminal()
    try {
      t.draw()
      await vi.advanceTimersByTimeAsync(50)
      t.submission.start('/status')
      await vi.advanceTimersByTimeAsync(200)
      t.submission.fail(reason, false)
      await vi.advanceTimersByTimeAsync(5000)
      expect(t.received).toEqual([])
      expect(t.states.at(-1)).toBe('unsent')
      expect(t.submission.failed()).toMatchObject({ sent: false })
    } finally {
      t.submission.clear()
      t.parser.dispose()
    }
  }
})

it('sends no Enter after a command when its program is no longer free', async () => {
  let free = true
  const parser = usageScreen()
  parser.resize(80, 24)
  const sent: string[] = []
  const submission = codexSubmission(
    parser,
    (frame) => sent.push((frame as { data?: string }).data ?? ''),
    () => free,
    () => undefined,
    () => undefined,
    () => undefined
  )
  try {
    parser.feed(
      Buffer.from('\x1b[?2004h\x1b[2J\x1b[H\r\n› \r\n\r\n  GPT-6-Astra default · ~/demo'),
      () => submission.inspect()
    )
    await vi.advanceTimersByTimeAsync(50)
    submission.start('/status')
    free = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(sent).toEqual(['/status'])
    expect(submission.failed()).toMatchObject({ sent: false })
  } finally {
    submission.clear()
    parser.dispose()
  }
})

// The box of the real Codex 0.180.0 at 78 cells, read on 2027-01-01: 75 of them hold words, and a line
// whose last row is full, its spaces included, is followed by an empty row.
const a = (n: number) => 'a'.repeat(n)
const words = `${'x'.repeat(37)} ${'y'.repeat(37)}`
const china = '漢'.repeat(37)
const boxes: [string, string, string[]][] = [
  ['one below the edge', `${a(74)}\nend`, [a(74), 'end']],
  ['at the edge', `${a(75)}\nend`, [a(75), '', 'end']],
  ['one above the edge', `${a(76)}\nend`, [a(75), 'a', 'end']],
  ['the last line at the edge', `top\n${a(75)}`, ['top', a(75), '']],
  ['two rows, one below', `${a(149)}\nend`, [a(75), a(74), 'end']],
  ['two full rows', `${a(150)}\nend`, [a(75), a(75), '', 'end']],
  ['words up to the edge', `${words} ${words}\nend`, [words, words, '', 'end']],
  ['a space at the edge', `${a(74)} \nend`, [a(74), '', 'end']],
  ['two spaces over the edge', `${a(73)}  tail\nend`, [a(73), 'tail', 'end']],
  ['at the edge before an empty line', `${words}\n\nend`, [words, '', '', 'end']],
  ['wide characters below', `${china}\nend`, [china, 'end']],
  ['wide characters at the edge', `${china}a\nend`, [`${china}a`, '', 'end']],
  ['wide characters above', `${china}ab\nend`, [china, 'ab', 'end']]
]
it.each(boxes)('sends a text with a row %s', async (_, text, rows) => {
  for (const [frame, over] of [
    ['─'.repeat(78), '─'.repeat(78)],
    ['', '']
  ]) {
    const parser = usageScreen()
    parser.resize(78, 50)
    const sent: string[] = []
    const draw = (shown: string[]) =>
      parser.feed(
        Buffer.from(
          `\x1b[?2004h\x1b[2J\x1b[H>_ Codex\r\n\r\n${frame}\r\n› ${shown.join('\r\n  ')}\r\n${over}\r\n  GPT`
        ),
        () => submission.inspect()
      )
    const submission: ReturnType<typeof codexSubmission> = codexSubmission(
      parser,
      (frame) => {
        const { data } = frame as { data?: string }
        if (data) {
          sent.push(data)
          draw(data === '\r' ? [''] : rows)
        }
      },
      () => true,
      () => undefined,
      () => undefined,
      () => undefined
    )
    try {
      draw([''])
      await vi.advanceTimersByTimeAsync(50)
      submission.start(text)
      await vi.advanceTimersByTimeAsync(3000)
      expect(sent).toEqual([`\x1b[200~${text}\x1b[201~`, '\r'])
    } finally {
      submission.clear()
      parser.dispose()
    }
  }
})

it('sends no Enter when more empty rows stand there than Codex itself makes', async () => {
  const parser = usageScreen()
  parser.resize(78, 50)
  const sent: string[] = []
  const rule = '─'.repeat(78)
  const draw = (words: string) =>
    parser.feed(
      Buffer.from(`\x1b[?2004h\x1b[2J\x1b[H\r\n${rule}\r\n› ${words}\r\n${rule}\r\n  GPT`),
      () => submission.inspect()
    )
  const submission: ReturnType<typeof codexSubmission> = codexSubmission(
    parser,
    (frame) => {
      const { data } = frame as { data?: string }
      if (data) {
        sent.push(data)
        draw(`${a(74)}\r\n\r\n  end`)
      }
    },
    () => true,
    () => undefined,
    () => undefined,
    () => undefined
  )
  try {
    draw('')
    await vi.advanceTimersByTimeAsync(50)
    submission.start(`${a(74)}\nend`)
    await vi.advanceTimersByTimeAsync(3000)
    expect(sent).toHaveLength(1)
  } finally {
    submission.clear()
    parser.dispose()
  }
})
