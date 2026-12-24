/* eslint-disable max-lines -- Why: one table of cases over one way to open a chat. */
// The person's words on their way into the real Claude Code, through the app's own sessions. Runs
// only when asked for, and after each new Claude Code: DIRECTOR_REAL_CLAUDE=1, needs `claude`.
// CASES names some of them, RUNS how
// often each runs. DIRECTOR_HOST: see real-claude-fixture.ts.
import { existsSync, readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const real = vi.hoisted(() => ({
  world: undefined as undefined | ReturnType<(typeof import('./real-claude-fixture'))['world']>
}))
vi.mock('./runtime', async (original) => ({
  ...(await original<object>()),
  launchProgram: (...args: unknown[]) =>
    real.world!.launch(...(args as [string, string, string[], string, string])),
  // Its log stands in the test's own folder too.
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
import { sleep, world } from './real-claude-fixture'
import { sessions } from './sessions'
import { usageScreen } from './usage-screen'
import { watchTerminal } from './program-io'
import { saveBoard, type Chat, type View } from './shared'
import { claudeBox } from './claude-box'

const BY = { head: 'From the Director you report to' }
const RUNS = Number(process.env.RUNS ?? 3)
const BIG = `BIGSTART\n${Array.from({ length: 200 }, (_, i) => `line ${i} some words "q" \\ é here`)
  .join('\n')
  .slice(0, 7980)}\nBIGEND`
const LONG = 'many half typed words '.repeat(30).trim()

function open(name: string) {
  const node = {
    id: name,
    name,
    parent: null,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 0,
    depth: 0,
    messages: [],
    interactive: true
  } as unknown as Chat
  const view = {
    board: { nodes: [node], areas: [], run: 'r' },
    folder: `${real.world!.dir}/${name}`,
    available: ['claude'],
    roles: { director: '', manager: '' },
    settings: { force: true },
    quotas: {}
  } as unknown as View
  const states: string[] = []
  const waits: string[] = []
  const log: string[] = []
  const born = Date.now()
  let gap = 0
  let since = 0
  const update = () => {
    const now = node.question ? 'asks' : node.state
    if (states.at(-1) !== now) {
      states.push(now)
    }
    const at = `q${node.queued?.length ?? 0} ${node.outgoing ? 'typing' : '-'} ${node.state}`
    if (!log.at(-1)?.endsWith(at)) {
      log.push(`${((Date.now() - born) / 1000).toFixed(2)} ${at}`)
    }
    // How long one waited though nothing stood before it.
    const idle = !!node.queued?.length && !node.outgoing
    gap = since ? Math.max(gap, Date.now() - since) : gap
    since = idle ? since || Date.now() : 0
    if (node.queued?.length) {
      waits.push(
        node.question
          ? 'question'
          : node.covered
            ? 'covered'
            : node.outgoing
              ? 'one before it'
              : `other: ${node.state}`
      )
    }
  }
  const host = sessions(view, update)
  const until = async (what: string, test: () => unknown, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) {
      if (test()) {
        return
      }
    }
    throw new Error(
      `${name}: waited for ${what}. ${JSON.stringify({ states, line: node.line, q: node.queued, o: node.outgoing, c: node.covered, s: node.sent, u: node.unread })}\n${text()}`
    )
  }
  let screen = usageScreen()
  const text = () => screen.text()
  const asks = () => real.world!.asks.filter((a) => a.chat === name && a.main && !a.sub)
  const read = (mark: string) => asks().some((a) => a.all.includes(mark))
  const me = {
    node,
    host,
    states,
    waits,
    log,
    longest: () => gap,
    until,
    text,
    read,
    asks,
    say: (words: string) => host.say(node, words),
    /** Another agent says it. */
    tell: (...words: string[]) =>
      words.forEach((text) => {
        expect(host.say(node, text, 'Director', [], BY)).toEqual({ queued: false })
      }),
    /** Read once by Claude, whoever said it and in whatever order; nothing is left over. */
    async once(...words: string[]) {
      await until('everything read', () => words.every(read), 40000)
      await until(
        'nothing left',
        () => node.ready && !node.outgoing && !node.queued?.length && !node.sent && !node.unread,
        25000
      )
      const last = asks().at(-1)!.all
      expect([name, words.map((w) => last.split(w).length - 1)]).toEqual([name, words.map(() => 1)])
    },
    keys: (keys: string) => {
      const client = host.clients.get(name)!
      terminal(client.screen!, keys)
    },
    box: () => claudeBox(screen.solid())?.text.trim(),
    async start(returning = false) {
      screen = usageScreen()
      screen.resize(80, 24)
      host.launch(node, '', returning)
      await until('its terminal', () => host.clients.get(name))
      watchTerminal(host.clients.get(name)!.screen!, 'test', (t) =>
        screen.feed(Buffer.from(t), () => {})
      )
      await until('the prompt', () => node.ready || node.queued?.length)
    },
    /** The first words of a chat: from then on its inbox is known. */
    async hello() {
      me.say('Hello')
      await until('the answer', () => asks().length && node.ready && !node.outgoing)
    },
    async begin(wish: string) {
      me.say(`DO:${wish}`)
      await until('the turn', () => read(`DO:${wish}`))
      await sleep(1200)
      states.length = waits.length = 0
      gap = 0
      update()
    },
    /** Every message read once, in order; nothing left over; the chat shows each once. */
    async all(...words: string[]) {
      await until('everything read', () => words.every((w) => read(mark(w))))
      await until('the end', () => node.ready && !node.outgoing && !node.queued?.length)
      const last = asks().at(-1)!.all
      const found = words.map((w) => last.split(mark(w)).length - 1)
      expect([name, found]).toEqual([name, words.map(() => 1)])
      const places = words.map((w) => last.indexOf(mark(w)))
      expect(places).toEqual(places.toSorted((a, b) => a - b))
      const shown = node.messages.filter((m) => m.from === 'You').map((m) => m.text)
      expect(shown.filter((t) => words.includes(t))).toEqual(words)
      await until('nothing unread', () => !node.unread, 5000)
    }
  }
  return me
}
const mark = (words: string) => JSON.stringify(words).slice(1, -1)
const terminal = (screen: string, keys: string) => input(screen, keys)
let input: (screen: string, keys: string) => void
type Me = ReturnType<typeof open>

const half = async (me: Me, words: string, work: boolean) => {
  if (work) {
    await me.begin('sleep')
  }
  me.keys(words.includes('\n') || words.length > 200 ? `\x1b[200~${words}\x1b[201~` : words)
  await me.until('the half typed words', () => me.box())
  await sleep(300)
  const before = me.box()
  me.say('MARKA one')
  await me.until('MARKA read', () => me.read('MARKA one'))
  await me.until('the words back', () => me.box() === before)
  expect(me.asks().at(-1)!.all).not.toContain('half typed')
  await me.until(
    'the end',
    () => me.node.state === 'Idle' && !me.node.outgoing && !me.node.queued?.length
  )
  expect(me.box()).toBe(before)
}
/** At work the map says "Working" from the first to the last moment. */
const steady = (me: Me) => {
  expect(me.states.filter((s) => s !== 'Working')).toEqual(['Idle'])
  expect(me.longest()).toBeLessThan(700)
}
const cases: Record<string, (me: Me) => Promise<void>> = {
  /** Claude takes such signs out: the words it says it got are not quite those we typed. */
  'signs nobody sees': async (me) => {
    const words = 'MARKA\u200b one and the foo\u00adter'
    for (const work of [false, true]) {
      if (work) {
        await me.begin('sleep')
      }
      me.say(words)
      await me.until('it read', () => me.node.messages.some((m) => m.text.includes('MARKA')))
      await me.until('the end', () => me.node.ready && !me.node.outgoing && !me.node.unread)
      const shown = me.node.messages.map((m) => m.text)
      expect(shown.filter((s) => s.includes('MARKA'))).toHaveLength(1)
      expect(shown.join()).not.toContain('may not have arrived')
      me.node.messages = []
    }
  },
  async tool(me) {
    await me.begin('sleep')
    me.say('MARKA one')
    await me.all('MARKA one')
    steady(me)
    expect(me.asks()).toHaveLength(2)
  },
  async writing(me) {
    await me.begin('long')
    me.say('MARKA one')
    await me.all('MARKA one')
    steady(me)
  },
  async helpers(me) {
    await me.begin('eight')
    await me.until('the turn over', () => me.node.ready)
    me.say('MARKA one')
    await me.until('MARKA read', () => me.read('MARKA one'), 4000)
    expect(me.waits).toEqual([])
    await me.until(
      'all helpers done',
      () => real.world!.asks.filter((a) => a.chat === me.node.id && a.sub).length >= 16,
      25000
    )
  },
  async rest(me) {
    me.say('MARKA one')
    await me.all('MARKA one')
  },
  'half short at rest': (me) => half(me, 'half typed', false),
  'half short at work': (me) => half(me, 'half typed', true),
  'half long at rest': (me) => half(me, LONG, false),
  'half long at work': (me) => half(me, LONG, true),
  'half lines at rest': (me) => half(me, 'half typed\nsecond line\nthird', false),
  'half lines at work': (me) => half(me, 'half typed\nsecond line\nthird', true),
  async question(me) {
    me.say('DO:ask')
    await me.until(
      'the question',
      () => me.node.question && /Do you want to proceed/.test(me.text())
    )
    me.say('MARKA one')
    await sleep(2500)
    expect([me.node.question, me.node.queued?.length, me.read('MARKA')]).toEqual([true, 1, false])
    expect(me.text()).toContain('Do you want to proceed')
    me.keys('1')
    await me.all('MARKA one')
  },
  async menu(me) {
    me.say('DO:menu')
    await me.until('the menu', () => me.node.question && /Blue/.test(me.text()))
    me.say('MARKA one')
    await sleep(2500)
    expect([me.node.question, me.node.queued?.length]).toEqual([true, 1])
    me.keys('\r')
    await me.all('MARKA one')
    expect(me.asks().at(-1)!.all).toMatch(/Which colour\?[^}]*Red/)
  },
  /** Sent in the very moment the menu opens: it may go in, it may wait, it is never the answer. */
  async 'menu race'(me) {
    me.say('DO:menu')
    await me.until('the turn', () => me.read('DO:menu'))
    await sleep(Math.random() * 500)
    me.say('MARKA one')
    await me.until('the menu', () => me.node.question && /Blue/.test(me.text()))
    await sleep(2500)
    expect(me.box() ?? '').toBe('')
    me.keys('\r')
    await me.all('MARKA one')
    expect(me.asks().at(-1)!.all).toMatch(/Which colour\?[^}]*Red/)
  },
  /** The same with a permission question: nothing may run that the person did not allow. */
  async 'question race'(me) {
    const made = `${real.world!.dir}/${me.node.id}/made.txt`
    me.say('DO:ask')
    await me.until('the turn', () => me.read('DO:ask'))
    await sleep(Math.random() * 700)
    me.say('MARKA one')
    await me.until(
      'the question',
      () => me.node.question && /Do you want to proceed/.test(me.text())
    )
    await sleep(2500)
    expect([existsSync(made), me.box() ?? '']).toEqual([false, ''])
    me.keys('1')
    await me.all('MARKA one')
    expect(existsSync(made)).toBe(true)
  },
  async 'own menu at work'(me) {
    await me.begin('sleep')
    me.say('/model')
    await me.until('the menu', () => /Select model/.test(me.text()))
    me.say('MARKA one')
    await me.until('it waits', () => me.node.covered && me.node.queued?.length)
    expect(me.read('MARKA')).toBe(false)
    me.keys('\x1b')
    await me.until('MARKA read', () => me.read('MARKA one'))
  },
  /**
   * Claude gets a small part of the computer: it draws, and its menu comes much later. The words said
   * meanwhile picked an entry of it.
   */
  async 'own menu slow'(me) {
    await me.begin('sleep')
    const free = slowed(me)
    try {
      me.say('/model')
      me.say('MARKA one')
      await me.until('the menu', () => /Select model/.test(me.text()), 60000)
      await sleep(3000)
    } finally {
      free()
    }
    await sleep(2000)
    expect([me.read('MARKA'), /Select model/.test(me.text())]).toEqual([false, true])
    me.keys('\x1b')
    await me.until('MARKA read', () => me.read('MARKA one'))
    expect(me.text()).not.toMatch(/Set model|now using/i)
  },
  /** The row of the first one says nothing about the second. */
  async 'own menu twice'(me) {
    await me.begin('sleep')
    me.say('/model')
    await me.until('the menu', () => /Select model/.test(me.text()))
    await sleep(1000)
    me.keys('\x1b')
    await me.until('its end', () => me.box() !== undefined && !me.node.outgoing)
    await sleep(1000)
    const free = slowed(me)
    try {
      me.say('/model')
      me.say('MARKA one')
      await me.until('the menu', () => /Select model/.test(me.text()), 30000)
      await sleep(2000)
    } finally {
      free()
    }
    expect([me.read('MARKA'), /Select model/.test(me.text())]).toEqual([false, true])
    me.keys('\x1b')
    await me.until('MARKA read', () => me.read('MARKA one'))
  },
  /** The person opens it by its keys, and a message comes while Claude draws slowly. */
  async 'terminal menu slow'(me) {
    await me.begin('sleep')
    const free = slowed(me)
    try {
      me.keys('/model')
      me.keys('\r')
      await sleep(20)
      me.say('MARKA one')
      await me.until('the menu', () => /Select model/.test(me.text()), 60000)
      await sleep(3000)
    } finally {
      free()
    }
    await sleep(2000)
    expect([me.read('MARKA'), /Select model/.test(me.text())]).toEqual([false, true])
    expect([me.node.covered, me.node.queued?.length]).toEqual([true, 1])
    me.keys('\x1b')
    await me.until('MARKA read', () => me.read('MARKA one'))
    expect(me.text()).not.toMatch(/Set model|now using/i)
    await me.once('MARKA one')
  },
  /** Plain words typed there hold nothing that comes from Chat. */
  async 'terminal words'(me) {
    await me.hello()
    me.keys('TYPED herex')
    me.keys('\x7f')
    await me.until('it stands there', () => me.box() === 'TYPED here')
    me.keys('\r')
    const start = Date.now()
    me.say('MARKA one')
    await me.until('MARKA read', () => me.read('MARKA one'), 8000)
    expect(Date.now() - start).toBeLessThan(6000)
    await me.once('TYPED here', 'MARKA one')
  },
  /** Claude keeps both until its turn is over: the end of the first menu frees nothing. */
  async 'two menus after the turn'(me) {
    await me.begin('sleep')
    for (let i = 0; i < 2; i++) {
      me.keys('/memory')
      await me.until('it stands there', () => me.box() === '/memory')
      me.keys('\r')
      await me.until('it is taken', () => me.box() === '')
      await sleep(500)
    }
    me.say('MARKA one')
    await me.until('the first menu', () => /auto-memory folder/.test(me.text()), 30000)
    await sleep(2500)
    expect(me.read('MARKA')).toBe(false)
    me.keys('\x1b')
    const taken = () => real.world!.saved(me.node.id).split('"operation":"dequeue"').length - 1
    await me.until('the second menu', () => taken() === 2, 20000)
    await sleep(2500)
    expect([me.read('MARKA'), /auto-memory folder/.test(me.text())]).toEqual([false, true])
    me.keys('\x1b')
    await me.once('MARKA one')
  },
  /** Words just begun there are put aside and come back, though Claude draws them much later. */
  'just begun at rest': (me) => begun(me),
  async 'just begun at work'(me) {
    await me.begin('sleep')
    await begun(me)
  },
  /** Keys that change nothing on the screen hold nothing for good. */
  async 'keys without a trace'(me) {
    await me.hello()
    for (const key of ['\r', '\x7f']) {
      await sleep(4000)
      me.keys(key)
      await sleep(1000)
      me.say(`MARK ${JSON.stringify(key)}`)
      await me.until(
        'it is read',
        () => me.node.ready && !me.node.queued?.length && !me.node.outgoing
      )
    }
  },
  /** Words of the Terminal are decided while a menu holds a message from Chat. */
  async 'terminal words and a menu'(me) {
    await me.begin('sleep')
    me.keys('TYPED here')
    await me.until('it stands there', () => me.box() === 'TYPED here')
    me.keys('\r')
    await me.until('it is taken', () => me.box() === '')
    me.keys('/model')
    await me.until('the command', () => me.box() === '/model')
    me.keys('\r')
    me.say('MARKA one')
    await me.until('the menu', () => /Select model/.test(me.text()))
    await sleep(3000)
    expect([me.read('MARKA'), me.node.queued?.length]).toEqual([false, 1])
    me.keys('\x1b')
    await me.once('TYPED here', 'MARKA one')
    const shown = me.node.messages.filter((m) => m.from === 'You').map((m) => m.text)
    expect(shown).toEqual(['DO:sleep', 'TYPED here', 'MARKA one'])
  },
  /** Claude is at it for ten seconds; the words behind it go in meanwhile. */
  async 'compact at rest'(me) {
    await me.hello()
    me.say('/compact DO:slowly')
    me.say('MARKA one')
    me.say('MARKB two')
    await me.until('they are in', () => !me.node.queued?.length && !me.node.outgoing, 7000)
    expect(me.text()).toContain('Compacting')
    await me.until('both read', () => me.read('MARKA one') && me.read('MARKB two'), 40000)
    await me.until('the end', () => me.node.ready && !me.node.unread, 20000)
    const shown = me.node.messages.map((m) => m.text)
    expect(shown.filter((t) => /MARK|may not/.test(t))).toEqual(['MARKA one', 'MARKB two'])
  },
  async 'compact at work'(me) {
    await me.begin('sleep')
    me.say('/compact')
    me.say('MARKA one')
    await me.until('it is in', () => !me.node.queued?.length && !me.node.outgoing, 6000)
    await me.until('MARKA read', () => me.read('MARKA one'), 40000)
  },
  /** Claude keeps this one until its turn is over, and opens its menu then. */
  async 'menu after the turn'(me) {
    await me.begin('sleep')
    me.say('/memory')
    me.say('MARKA one')
    await me.until('the menu', () => /auto-memory folder/.test(me.text()), 30000)
    await sleep(2500)
    expect([me.read('MARKA'), /auto-memory folder/.test(me.text())]).toEqual([false, true])
    me.keys('\x1b')
    await me.until('MARKA read', () => me.read('MARKA one'))
  },
  /** At work this one leaves neither a row nor a menu: the next words still go in. */
  async 'command without a trace'(me) {
    await me.begin('sleep')
    me.say('/mcp')
    me.say('MARKA one')
    await me.until('MARKA read', () => me.read('MARKA one'), 45000)
  },
  /** On a busy computer the menu comes late: words said before it is there are no answer to it. */
  async 'own menu late'(me) {
    await me.begin('sleep')
    const claude = real.world!.claude(me.node.id)
    process.kill(claude, 'SIGSTOP')
    try {
      me.say('/model')
      await sleep(2500)
      me.say('MARKA one')
      await sleep(1000)
    } finally {
      process.kill(claude, 'SIGCONT')
    }
    await me.until('the menu', () => /Select model/.test(me.text()))
    await sleep(3000)
    expect([me.read('MARKA'), /Select model/.test(me.text())]).toEqual([false, true])
    me.keys('\x1b')
    await me.until('MARKA read', () => me.read('MARKA one'))
  },
  async 'clear at rest'(me) {
    me.say('First words')
    await me.until('the answer', () => me.asks().length === 1 && me.node.ready)
    const old = me.node.conversation
    me.say('/clear')
    await me.until('a new conversation', () => me.node.conversation !== old)
    me.say('MARKA one')
    await me.until('MARKA read', () => me.read('MARKA one'))
    expect(me.asks().at(-1)!.all).not.toContain('First words')
  },
  async 'clear at work'(me) {
    await me.begin('sleep')
    const old = me.node.conversation
    me.say('/clear')
    me.say('MARKA one')
    await me.until('a new conversation', () => me.node.conversation !== old)
    await me.until('MARKA read', () => me.read('MARKA one'))
    expect(me.asks().at(-1)!.all).not.toContain('DO:sleep')
    await me.until('the end', () => me.node.ready && !me.node.outgoing && !me.node.queued?.length)
    expect(me.longest()).toBeLessThan(700)
    expect(me.node.messages.filter((m) => m.text === '/clear')).toHaveLength(1)
  },
  async five(me) {
    await me.begin('sleep')
    const words = ['MARKA one', 'MARKB two', 'MARKC three', 'MARKD four', 'MARKE five']
    words.forEach(me.say)
    await me.all(...words)
    steady(me)
  },
  async 'five while writing'(me) {
    await me.begin('long')
    const words = ['MARKA one', 'MARKB two', 'MARKC three', 'MARKD four', 'MARKE five']
    words.forEach(me.say)
    await me.all(...words)
    steady(me)
  },
  /** Claude goes on at once with what waits: its parent is not told meanwhile that the turn is over. */
  async 'goes on while writing'(me) {
    await me.begin('long')
    const turns = me.asks().length
    me.node.completedTurn = undefined
    me.say('DO:sleep MARKA one')
    await me.until('the next turn', () => me.asks().length > turns && me.read('MARKA'), 30000)
    await sleep(3000)
    expect([me.node.completedTurn, me.node.state]).toEqual([undefined, 'Working'])
    await me.until('its end', () => me.node.completedTurn, 40000)
  },
  async 'big at rest'(me) {
    me.say(BIG)
    await me.all(BIG)
  },
  async 'big at work'(me) {
    await me.begin('sleep')
    me.say(BIG)
    await me.all(BIG)
    steady(me)
  },
  /** The program dies before it read them: they are typed again after the start, once. */
  async crash(me) {
    await me.begin('sleep')
    me.say('MARKA one')
    await me.until('it is taken', () => me.node.unread?.some((u) => u.text === 'MARKA one'))
    const saved = JSON.parse(JSON.stringify(saveBoard({ nodes: [me.node], areas: [], run: 'r' })))
      .nodes[0]
    expect(saved.unread).toHaveLength(2)
    me.host.close(me.node)
    Object.assign(me.node, { state: 'Paused' })
    await sleep(1500)
    await me.start(true)
    await me.all('MARKA one')
  },

  /** The app is gone while it types: the words went in, and no save says so. */
  async 'crash while typing'(me) {
    await me.hello()
    await again(me, true)
  },
  async 'crash before typing'(me) {
    await me.hello()
    await again(me, false)
  },

  // Other agents' messages, through Claude's own inbox.
  /** Before its first prompt a chat says nothing of its permission mode: typed, with the sender. */
  async 'agents before a prompt'(me) {
    me.host.say(me.node, '!touch\tmade.txt', 'Director', [], BY)
    await me.once('!touch    made.txt')
    expect(me.asks().at(-1)!.all).toContain(BY.head)
    expect(existsSync(`${real.world!.dir}/${me.node.id}/made.txt`)).toBe(false)
    me.tell('AGENTB two')
    await me.once('!touch    made.txt', 'AGENTB two')
    expect(me.node.messages.filter((m) => m.pass && !m.note).map((m) => m.text)).toEqual([
      'AGENTB two'
    ])
  },
  /** With every permission given Claude would ask its person about each one, and have it twice. */
  async 'bypass before a prompt'(me) {
    me.host.say(me.node, 'AGENTA one', 'Director', [], BY)
    await me.once('AGENTA one')
    me.host.say(me.node, 'AGENTB two', 'Director', [], BY)
    await me.once('AGENTA one', 'AGENTB two')
    await sleep(12000)
    await me.once('AGENTA one', 'AGENTB two')
    expect(me.text()).not.toContain('Held message')
  },
  /** Opened with every permission, used without, and changed back by a key: no hook says that. */
  async 'bypass by a key'(me) {
    const mode = async (on: boolean) => {
      for (let i = 0; i < 6 && /bypass permissions on/.test(me.text()) !== on; i++) {
        me.keys('\x1b[Z')
        await sleep(700)
      }
      expect(/bypass permissions on/.test(me.text())).toBe(on)
    }
    await mode(false)
    await me.hello()
    await mode(true)
    me.host.say(me.node, 'AGENTA one', 'Director', [], BY)
    await me.once('AGENTA one')
    expect(me.text()).not.toContain('Held message')
  },
  /** Neither comes whole with its hook: each is still known for what it is. */
  async 'two very long ones'(me) {
    await me.begin('sleep')
    const long = 'some more words '.repeat(1200)
    me.tell(`AGENTA one ${long}`)
    me.say(`MARKA one ${long}`)
    await me.once('AGENTA one', 'MARKA one')
    const mine = me.node.messages.filter((m) => m.from === 'You').map((m) => m.text.slice(0, 9))
    expect(mine).toEqual(['DO:sleep', 'MARKA one'])
  },
  async 'agents at rest'(me) {
    await me.hello()
    me.tell('AGENTA one', 'AGENTB two')
    await me.once('AGENTA one', 'AGENTB two')
    expect(me.node.messages.filter((m) => m.pass && !m.note).map((m) => m.text)).toEqual([
      'AGENTA one',
      'AGENTB two'
    ])
  },
  async 'agents at work'(me) {
    await me.begin('sleep')
    me.tell(...TEN)
    await me.once(...TEN)
    expect(me.waits).toEqual([])
    expect(me.states.filter((s) => s !== 'Working')).toEqual(['Idle'])
  },
  async 'agents while writing'(me) {
    await me.begin('long')
    me.tell(...TEN)
    await me.once(...TEN)
    expect(me.waits).toEqual([])
  },
  /** An open question stays open: another agent's words are no answer to it. */
  async 'agents at a question'(me) {
    const made = `${real.world!.dir}/${me.node.id}/made.txt`
    me.say('DO:ask')
    await me.until(
      'the question',
      () => me.node.question && /Do you want to proceed/.test(me.text())
    )
    me.tell('AGENTA one')
    me.say('MARKA one')
    await sleep(4000)
    expect([me.node.question, me.node.queued?.length, existsSync(made)]).toEqual([true, 1, false])
    expect(me.text()).toContain('Do you want to proceed')
    me.keys('1')
    await me.once('AGENTA one', 'MARKA one')
    expect(existsSync(made)).toBe(true)
  },
  async 'agents at a menu'(me) {
    me.say('DO:menu')
    await me.until('the menu', () => me.node.question && /Blue/.test(me.text()))
    me.tell('AGENTA one')
    me.say('MARKA one')
    await sleep(4000)
    expect([me.node.question, me.node.queued?.length]).toEqual([true, 1])
    me.keys('\r')
    await me.once('AGENTA one', 'MARKA one')
    expect(me.asks().at(-1)!.all).toMatch(/Which colour\?[^}]*Red/)
  },

  // Where the two ways meet.
  async 'both at rest'(me) {
    await me.hello()
    await both(me)
  },
  async 'both at work'(me) {
    await me.begin('sleep')
    await both(me)
    expect(me.states.filter((s) => s !== 'Working')).toEqual(['Idle'])
  },
  async 'both while writing'(me) {
    await me.begin('long')
    await both(me)
  },
  async 'both beside half typed at rest'(me) {
    await me.hello()
    await aside(me, 'half typed')
  },
  async 'both beside half typed at work'(me) {
    await me.begin('sleep')
    await aside(me, 'half typed')
  },
  async 'both beside half lines at work'(me) {
    await me.begin('sleep')
    await aside(me, 'half typed\nsecond line\nthird')
  },
  /** Nobody listens where the inbox should be: typed at once, by the rules for typing. */
  async 'refused at work'(me) {
    await me.begin('sleep')
    me.tell('AGENTA one', '!touch made.txt')
    me.say('MARKA one')
    await me.once('AGENTA one', '!touch made.txt', 'MARKA one')
    expect(me.asks().at(-1)!.all.split(BY.head).length - 1).toBe(2)
    expect(existsSync(`${real.world!.dir}/${me.node.id}/made.txt`)).toBe(false)
    refusedOnce()
  },
  async 'refused at a question'(me) {
    const made = `${real.world!.dir}/${me.node.id}/made.txt`
    me.say('DO:ask')
    await me.until(
      'the question',
      () => me.node.question && /Do you want to proceed/.test(me.text())
    )
    me.tell('AGENTA one')
    await sleep(4000)
    expect([me.node.question, me.node.queued?.length, existsSync(made)]).toEqual([true, 1, false])
    me.keys('1')
    await me.once('AGENTA one')
    refusedOnce()
  },
  async 'refused beside half typed'(me) {
    await me.hello()
    me.keys('half typed')
    await me.until('the half typed words', () => me.box())
    await sleep(300)
    me.tell('AGENTA one', 'AGENTB two')
    await me.until('both read', () => me.read('AGENTA one') && me.read('AGENTB two'))
    await me.until('the words back', () => me.box() === 'half typed')
    const last = me.asks().at(-1)!.all
    expect(['AGENTA one', 'AGENTB two', 'half typed'].map((w) => last.split(w).length - 1)).toEqual(
      [1, 1, 0]
    )
  },
  /** Claude takes the line and drops it in silence: said, and never typed as well. */
  async 'dropped in silence'(me) {
    await me.hello()
    await dropped(me)
  },
  async 'dropped in silence at work'(me) {
    await me.begin('sleep')
    await dropped(me)
  },
  /** Claude stands still for longer than any clock of ours: it has the message once. */
  async 'stands still'(me) {
    await me.begin('long')
    const pid = real.world!.claude(me.node.id)
    process.kill(pid, 'SIGSTOP')
    me.tell('AGENTA one')
    await sleep(16000)
    expect([me.node.queued, me.node.sent?.length]).toEqual([undefined, 1])
    process.kill(pid, 'SIGCONT')
    await me.once('AGENTA one')
    await sleep(6000)
    await me.once('AGENTA one')
  },
  /** The program is killed with both kinds unread, and opened again. */
  async 'killed with both unread'(me) {
    await me.begin('sleep')
    me.tell('AGENTA one', 'AGENTB two')
    me.say('MARKA one')
    await me.until('it is taken', () => me.node.unread?.some((u) => u.text === 'MARKA one'))
    await sleep(500)
    const saved = JSON.parse(JSON.stringify(saveBoard({ nodes: [me.node], areas: [], run: 'r' })))
      .nodes[0]
    expect([saved.unread.length, saved.sent.length]).toEqual([2, 2])
    real.world!.kill(me.node.id)
    await sleep(1500)
    me.host.close(me.node)
    Object.assign(me.node, { state: 'Paused', unread: saved.unread, sent: saved.sent })
    await me.start(true)
    await me.once('AGENTA one', 'AGENTB two', 'MARKA one')
  },
  /** Each is read in one of the two conversations, never in both and never in none. */
  async 'clear with both unread'(me) {
    await me.begin('sleep')
    const old = me.node.conversation
    me.tell('AGENTA one')
    me.say('/clear')
    me.tell('AGENTB two')
    me.say('MARKA one')
    await me.until('a new conversation', () => me.node.conversation !== old, 30000)
    await me.until('MARKA read', () => me.read('MARKA one'), 30000)
    await me.until(
      'nothing left',
      () => me.node.ready && !me.node.outgoing && !me.node.queued?.length && !me.node.sent,
      25000
    )
    const all = me.asks().map((a) => a.all)
    const talks = [
      all.findLast((a) => a.includes('DO:sleep'))!,
      all.findLast((a) => !a.includes('DO:sleep'))!
    ].join('\n')
    expect(['AGENTA one', 'AGENTB two', 'MARKA one'].map((w) => talks.split(w).length - 1)).toEqual(
      [1, 1, 1]
    )
  }
}
async function begun(me: Me) {
  const free = slowed(me)
  try {
    me.keys('half')
    me.say('MARKA one')
    await me.until('MARKA read', () => me.read('MARKA one'), 60000)
  } finally {
    free()
  }
  await me.until('the words back', () => me.box() === 'half')
  await me.once('MARKA one')
  expect(me.asks().at(-1)!.all).not.toContain('half')
}
async function dropped(me: Me) {
  me.tell('AGENTA one')
  await me.until('it is said', () => !me.node.sent, 60000)
  expect(me.node.messages.map((m) => m.text)).toContain('Message from Director not confirmed')
  me.say('MARKA one')
  await me.once('MARKA one')
  // From now on they are typed.
  me.host.say(me.node, 'AGENTB two', 'Director', [], BY)
  await me.once('MARKA one', 'AGENTB two')
  expect([me.read('AGENTA one'), me.node.queued]).toEqual([false, undefined])
}
/** Saved in the moment words are on their way, then everything ends, with them in the chat or not. */
async function again(me: Me, went: boolean) {
  me.say('MARKA one')
  const saved = JSON.parse(JSON.stringify(saveBoard({ nodes: [me.node], areas: [], run: 'r' })))
    .nodes[0]
  expect(saved.queued.map((q: { text: string }) => q.text)).toEqual(['MARKA one'])
  if (went) {
    await me.until('it is read', () => me.read('MARKA one') && me.node.ready)
  }
  real.world!.kill(me.node.id)
  await sleep(1500)
  me.host.close(me.node)
  // All of one moment: how far the chat was read too, or its own words would stand before that.
  const { queued, unread, messages, transcript, transcriptCursor } = saved
  Object.assign(me.node, {
    state: 'Paused',
    queued,
    unread,
    messages,
    transcript,
    transcriptCursor,
    outgoing: undefined
  })
  await me.start(true)
  await me.until(
    'the words',
    () => me.read('MARKA one') && me.node.ready && !me.node.queued?.length
  )
  await sleep(3000)
  me.say('MARKB two')
  await me.once('MARKA one', 'MARKB two')
  expect(me.node.messages.filter((m) => m.text === 'MARKA one')).toHaveLength(1)
}
/** Lets Claude run for 6 of every 100 milliseconds, as on a computer with too much to do. */
function slowed(me: Me) {
  const pid = real.world!.claude(me.node.id)
  let on = true
  void (async () => {
    while (on) {
      process.kill(pid, 'SIGSTOP')
      await sleep(94)
      process.kill(pid, 'SIGCONT')
      await sleep(6)
    }
  })().catch(() => undefined)
  return () => void (on = false)
}
const TEN = Array.from({ length: 10 }, (_, i) => `AGENT${'ABCDEFGHIJ'[i]} words`)
const MIX = ['MARKA one', 'MARKB two', 'MARKC three']
async function both(me: Me) {
  MIX.forEach((words, i) => {
    me.tell(`AGENT${'ABC'[i]} words`)
    me.say(words)
  })
  await me.once(...MIX, ...TEN.slice(0, 3))
  const last = me.asks().at(-1)!.all
  const places = MIX.map((w) => last.indexOf(w))
  expect(places).toEqual(places.toSorted((a, b) => a - b))
}
/** The person's half typed words are there again, and nobody ever read them. */
async function aside(me: Me, words: string) {
  me.keys(words.includes('\n') ? `\x1b[200~${words}\x1b[201~` : words)
  await me.until('the half typed words', () => me.box())
  await sleep(300)
  const before = me.box()
  me.tell('AGENTA words')
  me.say('MARKA one')
  me.tell('AGENTB words')
  await me.until(
    'all read',
    () => ['AGENTA words', 'MARKA one', 'AGENTB words'].every(me.read),
    30000
  )
  await me.until('the words back', () => me.box() === before)
  await me.until(
    'the end',
    () => me.node.state === 'Idle' && !me.node.outgoing && !me.node.queued?.length && !me.node.sent,
    25000
  )
  const last = me.asks().at(-1)!.all
  expect(
    ['AGENTA words', 'MARKA one', 'AGENTB words', 'half typed'].map((w) => last.split(w).length - 1)
  ).toEqual([1, 1, 1, 0])
  expect(me.box()).toBe(before)
}
const refusedOnce = () =>
  expect(
    readFileSync(`${real.world!.dir}/signals.log`, 'utf8').split('did not take a message').length -
      1
  ).toBe(1)
const picked = process.env.CASES?.split(',') ?? Object.keys(cases)
const chats = picked.flatMap((name) =>
  Array.from({ length: RUNS }, (_, i) => ({ name, chat: `${name.replaceAll(' ', '-')}-${i}` }))
)

describe.runIf(process.env.DIRECTOR_REAL_CLAUDE)('the real Claude Code', () => {
  beforeAll(async () => {
    real.world = world()
    await real.world.open(chats.map((c) => c.chat))
    const { terminalCommand } = await import('./program-io')
    input = (screen, text) =>
      void terminalCommand({ action: 'input', id: screen, text }, {} as never, { screen } as Chat)
  })
  afterAll(async () => {
    console.log(
      `longest hook of ours ${JSON.stringify(real.world!.held.toSorted((a, b) => b.ms - a.ms).slice(0, 3))}, stood still ${JSON.stringify(real.world!.stood)}`
    )
    await real.world!.close()
  })
  it.concurrent.each(chats)(
    '$chat',
    async ({ name, chat }) => {
      const me = open(chat)
      if (name.startsWith('refused') || name.startsWith('dropped')) {
        real.world!.bend.set(chat, ({ inbox }) => {
          if (inbox) {
            inbox.socket = name.startsWith('refused') ? `${inbox.socket}x` : real.world!.deaf
          }
        })
      }
      if (name.startsWith('bypass')) {
        real.world!.bypass.add(chat)
      }
      try {
        await me.start()
        await cases[name](me)
      } catch (e) {
        const log = `${real.world!.dir}/signals.log`
        const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n') : []
        const own = lines.filter((l) => l.includes(me.node.screen?.slice(0, 8) ?? '?'))
        console.log(
          [chat, (e as Error).message, me.text(), ...me.log, ...own, real.world!.saved(chat)].join(
            '\n'
          )
        )
        throw e
      } finally {
        me.host.close(me.node)
      }
    },
    90000
  )
})
