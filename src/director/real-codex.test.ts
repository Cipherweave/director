// Words on their way into the real Codex, through the app's own sessions. Runs only when asked
// for, and after each new Codex: DIRECTOR_REAL_CODEX=1. CASES names some, RUNS how often each runs,
// SIZE is the terminal's.
// DIRECTOR_HOST and DIRECTOR_CODEX: see real-codex-fixture.ts.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const real = vi.hoisted(() => ({
  world: undefined as undefined | ReturnType<(typeof import('./real-codex-fixture'))['world']>
}))
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  launchProgram: (...args: unknown[]) =>
    real.world!.launch(...(args as [string, string, string[], string, string])),
  get root() {
    return real.world?.dir ?? '/nonexistent'
  }
}))
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { sleep, world } from './real-codex-fixture'
import { sessions } from './sessions'
import { usageScreen } from './usage-screen'
import { boxText } from './idle-prompt'
import { terminalCommand, watchTerminal } from './program-io'
import { busyLine } from './terminal-dialog'
import { taskWord } from '../shared/agent-map/names'
import type { Chat, View } from './shared'

const [COLS, ROWS] = (process.env.SIZE ?? '80x24').split('x').map(Number)
const LONG = `BIGSTART\n${Array.from({ length: 60 }, (_, i) => `line ${i} some words "q" \\ é here ${'and more '.repeat(i % 12)}`.trimEnd()).join('\n')}\n\nBIGEND`
/** One row far wider than any terminal, an empty one, and a last one. */
const WIDE = `${'This row says nothing. '.repeat(40)}\n\nDo nothing but answer with the word PLUM.`
/** As long as a real helper's task: more rows than the box shows at once. */
const HELPER = `${'Say what you found, with the evidence for it, in one line. '.repeat(8)}\n\n${'Hand in with the command that the app gave you, once, at the end. '.repeat(12)}\nEND`
const rows = (count: number) =>
  `${Array.from({ length: count }, (_, i) => `row ${i} of a list, "é" 😀`).join('\n')}\n\nend`
const RULED = `RULED\n${'─'.repeat(COLS)}\n› 1. not a choice\n${'─'.repeat(200)}\nend`
let made: Promise<void> | undefined
const mark = (words: string) => JSON.stringify(words).slice(1, -1)

function open(name: string) {
  const node = {
    id: name,
    name,
    parent: null,
    agent: 'codex',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: 1,
    messages: [],
    interactive: true
  } as unknown as Chat
  const view = {
    board: { nodes: [node], areas: [], run: 'r' },
    folder: `${real.world!.dir}/${name}`,
    available: ['codex'],
    roles: { director: '', manager: '' },
    settings: { force: true, recordSignals: true },
    quotas: {}
  } as unknown as View
  const states: string[] = []
  const lines: string[] = []
  const update = () => {
    const now = node.question ? 'asks' : node.state
    if (states.at(-1) !== now) {
      states.push(now)
    }
    if (lines.at(-1) !== node.line) {
      lines.push(node.line)
    }
  }
  const host = sessions(view, update)
  let screen = usageScreen()
  const raw: string[] = []
  const text = () => screen.text()
  const asks = () => real.world!.asks.filter((a) => a.chat === name)
  const read = (words: string) => asks().some((a) => a.all.includes(mark(words)))
  const until = async (what: string, test: () => unknown, ms = 25000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) {
      if (test()) {
        return
      }
      if (node.state === 'Paused' && host.clients.get(name)) {
        break
      }
    }
    const now = {
      states,
      line: node.line,
      r: node.reloading,
      q: node.queued,
      o: node.outgoing,
      a: asks().length
    }
    throw new Error(`${name}: waited for ${what}. ${JSON.stringify(now).slice(0, 600)}\n${text()}`)
  }
  const me = {
    raw,
    node,
    view,
    host,
    states,
    lines,
    until,
    text,
    read,
    asks,
    say: (words: string) => host.say(node, words),
    keys: (text: string) => {
      const screen = host.clients.get(name)!.screen!
      void terminalCommand({ action: 'input', id: screen, text }, {} as never, { screen } as Chat)
    },
    box: () => boxText(screen.solid(), 'codex'),
    async start(task = '', returning = false) {
      screen = usageScreen()
      screen.resize(COLS, ROWS)
      // Codex makes its files as it first opens: two at once in a new home end each other.
      const before = made
      let opened = () => {}
      made = new Promise((done) => (opened = done))
      await before
      host.launch(node, task, returning)
      setTimeout(opened, 3000)
      await until('its terminal', () => host.clients.get(name))
      const client = host.clients.get(name)!
      if (process.env.SIZE) {
        const { screen: id } = client
        void terminalCommand(
          { action: 'size', id, x: COLS, y: ROWS },
          {} as never,
          {
            screen: id
          } as Chat
        )
      }
      watchTerminal(client.screen!, 'test', (t) => {
        raw.push(t)
        screen.feed(Buffer.from(t), () => {})
      })
    },
    /** Each read once by Codex, in this order, and nothing is left over. */
    async all(...words: string[]) {
      await until('everything read', () => words.every(read), Number(process.env.READ ?? 40000))
      await until('the end', () => node.ready && !node.outgoing && !node.queued?.length, 30000)
      const last = asks().at(-1)!.all
      const places = words.map((w) => last.indexOf(mark(w)))
      expect([name, words.map((w) => last.split(mark(w)).length - 1)]).toEqual([
        name,
        words.map(() => 1)
      ])
      expect(places).toEqual(places.toSorted((a, b) => a - b))
      expect(me.box()).toBe('')
    }
  }
  return me
}
type Me = ReturnType<typeof open>

const cases: Record<string, (me: Me) => Promise<void>> = {
  async 'first task'(me) {
    await me.start('MARKA one')
    await me.all('MARKA one')
    me.say('MARKB two')
    await me.all('MARKA one', 'MARKB two')
    me.say(LONG)
    await me.all('MARKA one', 'MARKB two', LONG)
  },
  /** More rows than a box shows: a long list or a log given to a helper. */
  async 'very long'(me) {
    await me.start('MARKA one')
    await me.all('MARKA one')
    const [long, longer] = [rows(700), rows(5000)]
    me.say(long)
    await me.all('MARKA one', long)
    me.say(longer)
    await me.all('MARKA one', long, longer)
  },
  async 'long first task'(me) {
    await me.start(LONG)
    await me.all(LONG)
    me.say(RULED)
    await me.all(LONG, RULED)
  },
  /** On a computer so busy that Codex answers late: given once, and never called "not sent". */
  async 'helper task'(me) {
    await me.start(HELPER)
    await me.all(HELPER)
    expect(me.lines.filter((l) => /not sent/.test(l))).toEqual([])
  },
  /** A task from a file: TASK names it. */
  async 'from a file'(me) {
    const text = readFileSync(process.env.TASK!, 'utf8')
    await me.start(text)
    await me.all(text)
    expect(me.lines.filter((l) => /not sent/.test(l))).toEqual([])
  },
  async 'wide row'(me) {
    await me.start('MARKA one')
    await me.all('MARKA one')
    me.say(WIDE)
    await me.all('MARKA one', WIDE)
  },
  async busy(me) {
    await me.start('DO:sleep')
    await me.until('the turn', () => me.read('DO:sleep') && me.node.state === 'Working')
    me.say('MARKA one')
    await me.all('DO:sleep', 'MARKA one')
    me.say('DO:long')
    await me.until('the turn', () => me.read('DO:long'))
    await sleep(1500)
    expect(me.node.state).toBe('Working')
    me.say('MARKB two')
    await me.all('DO:sleep', 'MARKA one', 'DO:long', 'MARKB two')
  },
  /** A test that runs on is a row on the map until it ends, as with Claude. */
  async 'left running'(me) {
    await me.start('DO:back')
    const row = () => me.view.board.nodes.find((n) => n.helper === 'Process')
    await me.until('its row', () => row() && !row()!.retired, 25000)
    expect([row()!.state, taskWord(row()!)]).toEqual(['Working', 'Testing'])
    await me.until('its end', () => row()!.retired || row()!.archived, 20000)
  },
  /** No hook tells of it: only the screen says that the turn is over. */
  async 'stopped turn'(me) {
    await me.start('DO:long')
    await me.until('its busy line', () => busyLine(me.text()) && me.node.state === 'Working')
    me.keys('\x1b')
    await me.until('the prompt', () => me.node.ready && !busyLine(me.text()))
    me.say('MARKA one')
    await me.all('MARKA one')
  },
  async question(me) {
    await me.start('DO:ask')
    await me.until('the question', () => me.node.question && /1\. Yes/.test(me.text()))
    me.say('MARKA one')
    await sleep(2500)
    expect([me.node.question, me.node.queued?.length, me.read('MARKA one')]).toEqual([
      true,
      1,
      false
    ])
    me.keys('y')
    await me.all('DO:ask', 'MARKA one')
    expect(existsSync(`${real.world!.dir}/${me.node.id}/made.txt`)).toBe(true)
  },
  /** The person's own words in the box: ours wait and never go in among them. */
  async 'half typed'(me) {
    await me.start('MARKA one')
    await me.all('MARKA one')
    me.keys('half typed')
    await me.until('the half typed words', () => me.box() === 'half typed')
    me.say('MARKB two')
    await sleep(5000)
    expect([me.box(), me.read('MARKB two')]).toEqual(['half typed', false])
    me.keys('\x7f'.repeat(10))
    await me.all('MARKA one', 'MARKB two')
  },
  async resume(me) {
    await me.start('MARKA one')
    await me.all('MARKA one')
    me.host.close(me.node)
    await me.until('its end', () => !me.host.clients.get(me.node.id))
    await sleep(1000)
    await me.start('', true)
    await me.until('the prompt', () => me.node.ready)
    me.say('MARKB two')
    await me.all('MARKA one', 'MARKB two')
  }
}
/** With a real account: the answers come back into the chat, also after it was closed and opened. */
async function signedIn(me: Me) {
  const answer = (word: string) => () =>
    me.node.ready && me.node.messages.some((m) => m.from !== 'You' && m.text.trim() === word)
  me.node.effort = 'low'
  await me.start('Do nothing but answer with the word KIWI.')
  await me.until('the first answer', answer('KIWI'), 40000)
  me.say(WIDE)
  await me.until('the second answer', answer('PLUM'), 40000)
  me.host.close(me.node)
  await me.until('its end', () => !me.host.clients.get(me.node.id))
  await sleep(1000)
  await me.start('', true)
  await me.until('the prompt', () => me.node.ready)
  me.say('Which two words did you answer with? Write them in small letters, with one space.')
  await me.until('the third answer', answer('kiwi plum'), 40000)
}
/** A new chat takes the notes over and confirms them itself; then it takes messages as before. */
async function reloaded(me: Me) {
  const answered = (word: string) => () =>
    me.node.ready && me.node.messages.some((m) => m.from !== 'You' && m.text.trim() === word)
  me.node.effort = 'low'
  await me.start('Do nothing but answer with the word KIWI.')
  await me.until('the answer', answered('KIWI'), 40000)
  const before = me.node.conversation
  me.host.reload(me.node)
  await me.until('the reload', () => me.node.reloadError || !me.node.reloading, 90000)
  expect([me.node.reloadError, me.node.conversation !== before]).toEqual([undefined, true])
  me.say('Do nothing but answer with the word PLUM.')
  await me.until('the answer of the new chat', answered('PLUM'), 40000)
}
if (process.env.DIRECTOR_CODEX_HOME) {
  Object.keys(cases).forEach((name) => delete cases[name])
  Object.assign(cases, { 'signed in': signedIn, reload: reloaded })
}
const RUNS = Number(process.env.RUNS ?? 1)
const chats = (process.env.CASES?.split(',') ?? Object.keys(cases).filter((name) => process.env.TASK || name !== 'from a file')).flatMap((name) =>
  Array.from({ length: RUNS }, (_, i) => ({ name, chat: `${name.replaceAll(' ', '-')}-${i}` }))
)

describe.runIf(process.env.DIRECTOR_REAL_CODEX)('the real Codex', () => {
  beforeAll(async () => {
    real.world = world()
    await real.world.open(chats.map((c) => c.chat))
  })
  afterAll(() => {
    if (process.env.RAW) {
      writeFileSync(`${process.env.RAW}.log`, real.world!.log())
    }
    return real.world!.close()
  })
  it.concurrent.each(chats)(
    '$chat',
    async ({ name, chat }) => {
      const me = open(chat)
      try {
        await cases[name](me)
      } catch (e) {
        const own = real
          .world!.log()
          .split('\n')
          .filter((l) => chats.length === 1 || l.includes(me.node.screen?.slice(0, 8) ?? '?'))
        const last = me.asks().at(-1)?.all.slice(-1500)
        if (process.env.RAW) {
          writeFileSync(`${process.env.RAW}-${chat}`, me.raw.join(''))
        }
        console.log(
          [name, (e as Error).message, me.asks().at(-1)?.tools.join(), last, ...own].join('\n')
        )
        throw e
      } finally {
        me.host.close(me.node)
      }
    },
    process.env.DIRECTOR_CODEX_HOME ? 200000 : 100000
  )
})
