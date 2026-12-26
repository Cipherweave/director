import { mkdir, mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepAnswer } from './answer'
import { codexWaker } from './codex-waker'
import { waiter } from './waiter'
import { notTaken } from './hand-in'
import { newsForHook, queueNews } from './news'
import { again, check, keeper, newsLines, owe, received, waiting } from './receipts'
import { chat, manager, MIN, t0, world } from './team-world'
import { pendingFor, wakeIdle } from './wake-idle'
import { saveBoard } from './shared'
import { teamNote } from './team-note'

const LINE = '- h finished just now: “BANANA”'
const stamp = (at: number) => new Date(at).toISOString()
const hook = (text: string, at: number) =>
  JSON.stringify({
    type: 'attachment',
    timestamp: stamp(at),
    attachment: { type: 'hook_additional_context', content: [`<message>\n${text}\n</message>`] }
  })
let folder = ''
let file = ''
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'receipts-'))
  file = join(folder, 'chat.jsonl')
  await writeFile(file, `${hook('Earlier', 0)}\n`)
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const w0 = (m: ReturnType<typeof manager>) => world(m).board
const rested = (now: number) => manager('m', { state: 'Idle', end: now })

describe('what a parent was handed is kept until its chat shows it', () => {
  it.each([false, true])(
    'keeps 25 unread answers in order across notes, reload: %s',
    async (reload) => {
      const m = manager('m', { state: 'Working' })
      const h = chat('h', 'm')
      let board = world(m, h).board
      teamNote(board, m, t0)?.read()
      const expected = Array.from(
        { length: 25 },
        (_, i) => `Answer ${String(i + 1).padStart(2, '0')}.`
      )
      expected.forEach((text, i) => keepAnswer(h, text, t0 + i * 1000))
      const restore = () => {
        if (reload) board = JSON.parse(JSON.stringify(saveBoard(board)))
      }
      restore()
      const arrived: string[] = []
      for (const remaining of [13, 1, 0]) {
        const parent = board.nodes.find((n) => n.id === 'm')!
        const child = board.nodes.find((n) => n.id === 'h')!
        const note = teamNote(board, parent, t0 + MIN)!
        const answers = note.text.match(/Answer \d{2}\./g) ?? []
        expect(answers).toEqual(expected.slice(arrived.length, arrived.length + 12))
        if (remaining) expect(note.text).toContain(`and ${remaining} more:`)
        owe(parent, newsLines(note.text), t0 + MIN, note.marks)
        expect(
          [...(child.answers ?? []), child.result!].filter((a) => a.seen?.includes('m'))
        ).toHaveLength(arrived.length)
        restore()
        const back = board.nodes.find((n) => n.id === 'm')!
        await appendFile(file, `${hook(note.text, t0 + MIN)}\n`)
        await check(board, back, file, t0 + MIN)
        arrived.push(...answers)
      }
      expect(arrived).toEqual(expected)
      expect(
        teamNote(
          board,
          board.nodes.find((n) => n.id === 'm')!,
          t0 + MIN
        )
      ).toBeUndefined()
    }
  )
  it('reads what both programs record as shown to the model, and nothing else', () => {
    expect(received(hook(LINE, t0))?.text).toContain(LINE)
    const typed = { type: 'user', message: { content: [{ type: 'text', text: LINE }] } }
    expect(received(JSON.stringify(typed))?.text).toContain(LINE)
    for (const role of ['user', 'developer']) {
      const payload = { type: 'message', role, content: [{ type: 'input_text', text: LINE }] }
      expect(received(JSON.stringify({ type: 'response_item', payload }))?.text).toContain(LINE)
    }
    // What a hook printed is not yet what the chat took in; a reply that quotes it is no receipt.
    const printed = { type: 'attachment', attachment: { type: 'hook_success', stdout: LINE } }
    const reply = { type: 'assistant', message: { content: [{ type: 'text', text: LINE }] } }
    expect(received(JSON.stringify(printed))).toBeUndefined()
    expect(received(JSON.stringify(reply))).toBeUndefined()
  })
  it('forgets it once the chat shows it', async () => {
    const m = rested(t0)
    owe(m, [LINE], t0)
    await appendFile(file, `${hook(LINE, t0 + 1000)}\n`)
    await check(w0(m), m, file, t0 + MIN)
    expect(m.owed).toBeUndefined()
  })
  it('marks only what is missing to go again, after the parent rests', async () => {
    const m = rested(t0)
    owe(m, [LINE, '- k asks: “two?”'], t0)
    await appendFile(file, `${hook(LINE, t0)}\n`)
    await check(w0(m), m, file, t0 + 10000)
    expect(again(m)).toBeUndefined()
    m.state = 'Working'
    await check(w0(m), m, file, t0 + MIN)
    expect(again(m)).toBeUndefined()
    m.state = 'Idle'
    await check(w0(m), m, file, t0 + MIN)
    expect(again(m)?.lines).toEqual(['- k asks: “two?”'])
  })
  it('does not take an older equal line for this one', async () => {
    const m = rested(t0 + 10 * MIN)
    await appendFile(file, `${hook(LINE, t0)}\n`)
    owe(m, [LINE], t0 + 10 * MIN)
    await check(w0(m), m, file, t0 + 11 * MIN)
    expect(again(m)?.lines).toEqual([LINE])
  })
  it('stops trying after five times and keeps it', async () => {
    const m = rested(t0)
    owe(m, [LINE], t0)
    let now = t0
    let sends = 1
    for (let i = 0; i < 20; i++) {
      now += 11 * MIN
      m.end = now
      await check(w0(m), m, file, now)
      const due = again(m)
      if (due) {
        sends++
        due.sent(now)
      }
    }
    expect(sends).toBe(5)
    expect(m.owed).toHaveLength(1)
  })
  it('never sends again when the chat cannot be read', async () => {
    const m = rested(t0 + MIN)
    owe(m, [LINE], t0)
    await check(w0(m), m, join(folder, 'gone.jsonl'), t0 + 5 * MIN)
    expect(again(m)).toBeUndefined()
    expect(m.owed).toHaveLength(1)
  })
  it('keeps a piece of news the same way, once the hook reply left', () => {
    const m = rested(t0)
    queueNews(m, 'h: done')
    newsForHook(
      m,
      () => {},
      (settle) => settle(false)
    )
    expect(m.owed).toBeUndefined()
    newsForHook(
      m,
      () => {},
      (settle) => settle(true)
    )
    expect(m.news).toBeUndefined()
    expect(m.owed?.[0].lines).toEqual(['h: done'])
  })
  it('hands a lost wake to a resting parent once more, and survives a restart', async () => {
    const m = manager('m', { interactive: false, completedTurn: true, state: 'Idle', end: t0 })
    const h = chat('h', 'm', { interactive: false, task: { state: 'open', at: t0 } as never })
    const w = world(m, h)
    keepAnswer(h, 'BANANA', t0)
    const said: string[] = []
    const run = (node: typeof m, now: number) =>
      wakeIdle(
        { board: w.board, settings: {} } as never,
        () => false,
        (n, text) => n === node && said.push(text),
        () => {},
        now
      )
    run(m, t0 + MIN)
    expect(said).toHaveLength(1)
    const saved = JSON.parse(JSON.stringify(w.board))
    w.board.nodes = saved.nodes
    const back = w.board.nodes.find((n) => n.id === 'm')!
    back.end = t0 + MIN
    await check(w.board, back, file, t0 + 3 * MIN)
    run(back, t0 + 3 * MIN)
    run(back, t0 + 3 * MIN + 1000)
    expect(said).toHaveLength(2)
    expect(said[1]).toContain(newsLines(said[0])[0])
  })
})

describe('every resting parent is woken', () => {
  it('also while a reload of it waits for a quiet moment that does not come', () => {
    const m = manager('m', {
      interactive: false,
      completedTurn: true,
      state: 'Idle',
      end: t0,
      tasks: 2,
      health: { compactions: 6 }
    })
    const h = chat('h', 'm')
    const w = world(m, h)
    keepAnswer(h, 'BANANA', t0)
    const board = { board: w.board, settings: {} } as never
    // The person asked for a reload, which waits while the manager's own commands run.
    m.reloadWhenFree = true
    let said = ''
    wakeIdle(
      board,
      () => false,
      (n, text) => n === m && (said = text),
      () => {},
      t0 + MIN
    )
    expect(said).toContain('BANANA')
  })
})

describe('a terminal parent is woken by its own program', () => {
  const setUp = (agent: 'claude' | 'codex') => {
    const m = manager('m', {
      agent,
      interactive: true,
      completedTurn: true,
      conversation: 'c1',
      state: 'Idle',
      end: t0
    })
    const h = chat('h', 'm')
    const w = world(m, h)
    keepAnswer(h, 'BANANA', t0)
    return { m, h, w }
  }
  const call = (born: number, sent: (settle: (ok: boolean) => void) => void) => ({
    hook_event_name: 'DirectorWait',
    session_id: 'c1',
    born,
    delivered: sent
  })
  it('Claude: only the newest waiter is given words, once, and they stay unread until shown', async () => {
    const { m, h, w } = setUp('claude')
    const wait = waiter(w.board, m, () => {})
    const given = (born: number) => wait(call(born, (settle) => settle(true)))
    expect(JSON.stringify(await given(2))).toContain('BANANA')
    expect(await given(1)).toEqual({ stop: true })
    expect(await given(2)).toBeUndefined()
    expect(h.result?.seen ?? []).not.toContain('m')
    await appendFile(file, `${hook(m.owed![0].lines.join('\n'), Date.now())}\n`)
    await check(w.board, m, file)
    expect(h.result?.seen).toContain('m')
    expect(m.owed).toBeUndefined()
  })
  it('Claude: nothing while it works or a box is open', async () => {
    const { m, w } = setUp('claude')
    const wait = waiter(w.board, m, () => {})
    for (const busy of [{ state: 'Working' }, { question: true }] as const) {
      Object.assign(m, { state: 'Idle', question: false }, busy)
      expect(await wait(call(1, (settle) => settle(true)))).toBeUndefined()
    }
  })
  it('Codex: one queued message, not repeated while it is on its way', async () => {
    const { m, w } = setUp('codex')
    const queued: string[] = []
    const tick = codexWaker(
      { board: w.board, folder: '/f' } as never,
      () => true,
      () => {},
      async (_, thread, text) => void queued.push(`${thread} ${text}`)
    )
    await tick(t0 + MIN)
    await tick(t0 + MIN + 2000)
    expect(queued).toHaveLength(1)
    expect(queued[0]).toMatch(/^c1 [^]*BANANA/)
    expect(m.owed).toHaveLength(1)
  })
})

describe('the map says what has not arrived', () => {
  const setUp = () => {
    const m = manager('m', { state: 'Paused' })
    const h = chat('h', 'm')
    const w = world(m, h)
    keepAnswer(h, 'BANANA', t0)
    return { m, w }
  }
  it('after two minutes, with the reason, and no longer once it arrived', async () => {
    const { m, w } = setUp()
    waiting(w.board, m, t0 + MIN)
    expect(m.undelivered).toBeUndefined()
    waiting(w.board, m, t0 + 3 * MIN)
    expect(m.undelivered).toBe('1 message waiting: it is paused')
    w.read(t0 + 3 * MIN, m)
    waiting(w.board, m, t0 + 4 * MIN)
    expect(m.undelivered).toBeUndefined()
  })
  it('for every parent at its own pace of five seconds', async () => {
    const { m, w } = setUp()
    let updates = 0
    const tick = keeper(
      () => w.board,
      async () => undefined,
      () => updates++
    )
    await tick(t0 + MIN)
    await tick(t0 + 4 * MIN)
    await tick(t0 + 4 * MIN + 1000)
    expect(m.undelivered).toContain('waiting')
    expect(updates).toBe(1)
  })
})

describe('what goes again stays within one command line', () => {
  const note = (name: string, size = 3000) => `- ${name}: ${'x'.repeat(size)}`
  const owing = (...lines: string[]) => {
    const m = manager('m', {
      agent: 'codex',
      interactive: true,
      completedTurn: true,
      conversation: 'c1',
      state: 'Idle',
      end: t0
    })
    for (const line of lines) {
      owe(m, [line], t0)
    }
    for (const o of m.owed!) {
      o.due = true
    }
    return { m, w: world(m) }
  }
  const waker = (w: ReturnType<typeof world>, queue: (text: string) => Promise<void>) =>
    codexWaker(
      { board: w.board, folder: '/f' } as never,
      () => true,
      () => {},
      (_, __, text) => queue(text)
    )

  it('three full notes arrive over several wakes, each once', async () => {
    const notes = [note('one', 5000), note('two', 5000), note('three', 5000)]
    const { m, w } = owing(...notes)
    const queued: string[] = []
    const tick = waker(w, async (text) => void queued.push(text))
    for (let i = 1; i <= 6; i++) {
      await tick(t0 + i * MIN)
    }
    expect(queued).toHaveLength(3)
    notes.forEach((n, i) => expect(queued.filter((q) => q.includes(n))).toEqual([queued[i]]))
    expect(m.owed).toHaveLength(3)
  })
  it('a note longer than the limit goes alone', () => {
    const long = note('long', 9000)
    const { m } = owing(long, note('short', 10))
    expect(again(m)?.lines).toEqual([long])
    again(m)!.sent(t0)
    expect(again(m)?.lines).toEqual([note('short', 10)])
  })
  it('a start that fails waits longer each time, is logged once, and loses nothing', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { m, w } = owing(note('one', 10))
    const tried: number[] = []
    let now = t0 + MIN
    let works = false
    const tick = waker(w, async () => {
      tried.push(now)
      if (!works) {
        throw new Error('spawn ENAMETOOLONG')
      }
    })
    for (; now < t0 + 3 * MIN; now += 1000) {
      await tick(now)
    }
    expect(tried.slice(1).map((at, i) => at - tried[i])).toEqual([10000, 20000, 40000])
    expect(log).toHaveBeenCalledTimes(1)
    expect(m.owed?.[0]).toMatchObject({ due: true, tries: 1 })
    works = true
    for (; now < t0 + 6 * MIN; now += 1000) {
      await tick(now)
    }
    expect(m.owed?.[0].tries).toBe(2)
    expect(tried).toHaveLength(5)
    log.mockRestore()
  })
})

it('one wake stays under the command line limit, with long names and quotes; the rest follows', () => {
  const m = manager('m', { state: 'Idle', end: t0 })
  const helpers = Array.from({ length: 12 }, (_, i) => {
    const h = chat(`h${i}`, 'm', { name: `Helper ${i} ${'"long" '.repeat(300)}` })
    keepAnswer(h, `Done "${i}".`, t0)
    return h
  })
  const w = world(m, ...helpers)
  const resend = `- old ${'"'.repeat(3000)}`
  const news = `news ${'"'.repeat(3000)}`
  owe(m, [resend], t0)
  m.owed![0].due = true
  queueNews(m, news, true)
  const heard: string[] = []
  for (let i = 1; i <= 4; i++) {
    const pending = pendingFor(w.board, m, t0 + i * MIN)
    if (pending) {
      heard.push(pending.text)
      pending.sent(t0 + i * MIN)
    }
  }
  expect(heard.length).toBeGreaterThan(1)
  for (const text of heard) {
    expect(text.length + (text.match(/["\\]/g)?.length ?? 0)).toBeLessThanOrEqual(30000)
  }
  expect(heard.filter((x) => x.includes(resend))).toHaveLength(1)
  expect(heard.filter((x) => x.includes(news))).toHaveLength(1)
})

it('the list of a board saved by step 1 is still read', () => {
  const m = manager('m', { state: 'Paused' })
  const h = chat('h', 'm')
  const w = world(m, h)
  keepAnswer(h, 'BANANA', t0)
  waiting(w.board, m, t0 + MIN)
  const saved = JSON.parse(JSON.stringify({ ...m, since: m.waitingSince, waitingSince: undefined }))
  waiting(w.board, saved, t0 + 4 * MIN)
  expect(saved.since).toBeUndefined()
  expect(saved.undelivered).toBe('1 message waiting: it is paused')
})

it('sends nothing again when the saved chat has another form', async () => {
  const id = '11111111-2222-4333-8444-555555555555'
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', folder)
  await mkdir(join(folder, 'projects'))
  const path = join(folder, 'projects', `${id}.jsonl`)
  const m = manager('m', { state: 'Idle', end: t0 + MIN, conversation: id, agent: 'claude' })
  owe(m, [LINE], t0)
  const f = { hook_event_name: 'Stop', session_id: id, transcript_path: path }
  const handed = [{ text: 'Hello', from: 'You', at: t0, mark: 'abcd1234' }]
  const look = async () => {
    await check(w0(m), m, path, t0 + 10 * MIN)
    return [!!m.owed![0].due, (await notTaken(m, folder, f, handed)).length]
  }
  await writeFile(path, `${JSON.stringify({ kind: 'said', at: t0, words: 'Something' })}\n`)
  expect(await look()).toEqual([false, 0])
  // The same chat in the form of today: what is missing goes again.
  await writeFile(path, `${hook('Something', t0)}\n`)
  expect(await look()).toEqual([true, 1])
  vi.unstubAllEnvs()
})

it('a message a busy program never took goes back, however much tool output came after it', async () => {
  const id = '11111111-2222-4333-8444-666666666666'
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', folder)
  await mkdir(join(folder, 'projects'))
  const path = join(folder, 'projects', `${id}.jsonl`)
  const m = manager('m', { state: 'Idle', end: t0 + MIN, conversation: id, agent: 'claude' })
  const f = { hook_event_name: 'Stop', session_id: id, transcript_path: path }
  const handed = [{ text: 'Hello', from: 'You', at: t0, mark: 'abcd1234' }]
  const output = `${JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: 'x'.repeat(3e6) } })}\n`
  await writeFile(path, `${hook('Something', t0)}\n${output.repeat(6)}`)
  expect(await notTaken(m, folder, f, handed)).toHaveLength(1)
  await writeFile(path, output)
  expect(await notTaken(m, folder, f, handed)).toHaveLength(1)
  await writeFile(path, `${hook('Hello abcd1234', t0)}\n${output.repeat(6)}`)
  expect(await notTaken(m, folder, f, handed)).toHaveLength(0)
  vi.unstubAllEnvs()
})
