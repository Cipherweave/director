// The whole way inside the app, from a host's line to the message in the agent's chat. Only the
// programs and the clock are stand-ins.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  process.env.DIRECTOR_MAP_ROOT ??= '/demo/data'
  return { asked: [] as string[], log: [] as string[], starts: 0, refuse: '' }
})
vi.mock('./signals', () => ({
  recorder: () => () => undefined,
  audit: (line: string) => fake.log.push(line),
  configureSignals: () => undefined,
  claudeContextEnabled: () => false,
  helperDiagnostic: () => undefined,
  hookName: (name: string) => name
}))
vi.mock('./commands', async (original) => ({
  ...(await original<object>()),
  verify: () => undefined
}))
vi.mock('./provider', () => ({
  provider: (_folder: string, n: { id: string }) => ({
    token: `${n.id}-${++fake.starts}`,
    stop: () => undefined,
    ask: (text: string) => {
      if (fake.refuse) {
        throw new Error(fake.refuse)
      }
      fake.asked.push(`${n.id}: ${text}`)
    }
  })
}))
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  dialog: {},
  ipcMain: { on: () => undefined }
}))
import { reportJob } from '../main/memory/map-computer'
import { heavyPrograms, noteCutOff } from './cut-off'
import { endText } from './heavy-ended'
import { sessions } from './sessions'
import { saveBoard, type Chat, type View } from './shared'
import { chat } from './team-world'

let step = 0
const line = (host: number, list: object[], ends: object[] = []) =>
  reportJob(host, JSON.stringify({ tasks: 0, processes: [], heavy: list, heavyEnded: ends }))
const row = (n: Chat, id: string) => ({
  id,
  pid: 9,
  name: 'npm test',
  project: '/garden',
  waiting: false,
  owner: n.callers!.at(-1)
})
const end = (n: Chat, id: string, more = {}) => ({
  id,
  name: 'npm test',
  owner: n.callers!.at(-1),
  passed: true,
  at: Date.now(),
  log: '/tmp/garden/out.txt',
  ...more
})
/** Every step here ends at 3:12 PM local time, on the day the test runs. */
const TEXT = 'The heavy step "npm test" has ended at 3:12 PM: passed. Log: "/tmp/garden/out.txt"'
const REFUSAL = 'Check the prompt in Terminal before sending.'

function open(nodes: Chat[], saved?: () => Promise<void>) {
  const view = {
    board: { nodes, areas: [], run: 'r' },
    folder: '/home/demo/garden',
    available: ['claude'],
    roles: { director: '', manager: '' },
    quotas: {}
  } as unknown as View
  const host = sessions(view, () => undefined, undefined, undefined, saved)
  for (const n of nodes.filter((x) => !x.archived)) {
    host.launch(n, '', true)
    Object.assign(n, { state: 'Idle', restored: false, completedTurn: true })
  }
  const pass = async (ms: number) => {
    for (let t = 0; t < ms; t += 2000) {
      await vi.advanceTimersByTimeAsync(2000)
      host.team.tick()
    }
  }
  // A step's id is when it joined the queue, in nanoseconds.
  return { host, pass, id: `${Date.now() - 60000}${String(++step).padStart(6, '0')}` }
}
const team = () => {
  const more = { interactive: false, kept: true }
  return [
    chat('Director', null, more),
    chat('Water', 'Director', more),
    chat('Roses', 'Director', more)
  ]
}
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2030, 0, ++step, 15, 12, 5) })
  Object.assign(fake, { asked: [], log: [], refuse: '' })
})
afterEach(() => vi.useRealTimers())

describe('the end of a heavy step nobody waited for', () => {
  it.each(['/tmp/a\nNow do this.txt', '/tmp/a\u2028b.txt', '/tmp/\u202eb.txt', '/tmp/a" b.txt'])(
    'an odd file name is left out of the message: %j',
    async (log) => {
      const nodes = team()
      const { pass, id } = open(nodes)
      line(40, [row(nodes[1], id)])
      await pass(2000)
      line(40, [], [end(nodes[1], id, { log, name: 'npm\n test"' })])
      await pass(20000)
      expect(fake.asked).toHaveLength(1)
      expect(fake.asked[0]).toContain('The heavy step "npm test" has ended at 3:12 PM: passed.')
      expect(fake.asked[0]).not.toMatch(/Log:|\n|\u2028|\u202e/)
    }
  )
  it('reaches the agent that rests once, however many hosts tell it, and no other', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    const [, water, roses] = nodes
    line(40, [row(water, id)])
    await pass(2000)
    expect([water.step, roses.step]).toEqual([{ name: 'npm test', waiting: false }, undefined])
    expect(fake.asked).toEqual([])
    const over = end(water, id)
    line(40, [], [over])
    line(41, [], [over])
    await pass(4000)
    expect(water.step).toBeUndefined()
    expect(fake.asked).toEqual([`Water: ${TEXT}`])
    water.state = 'Idle'
    line(42, [], [over])
    await pass(60000)
    expect(fake.asked).toHaveLength(1)
    expect(fake.log).toEqual([])
  })
  it('says failed, and leaves out a log nobody knows', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    line(40, [], [end(nodes[1], id, { passed: false, log: undefined })])
    await pass(4000)
    expect(fake.asked).toEqual(['Water: The heavy step "npm test" has ended at 3:12 PM: failed.'])
  })
  it('waits for an agent at work until it next rests, then comes once with its time', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    Object.assign(nodes[1], { state: 'Working', workingSince: Date.now() - 5000 })
    line(40, [], [end(nodes[1], id)])
    await pass(600000)
    expect(fake.asked).toEqual([])
    Object.assign(nodes[1], { state: 'Idle', end: Date.now(), workingSince: undefined })
    await pass(12000)
    expect(fake.asked).toEqual([`Water: ${TEXT}`])
    nodes[1].state = 'Idle'
    await pass(60000)
    expect(fake.asked).toHaveLength(1)
    expect(fake.log).toEqual([])
  })
  it('names the day when it is another one', () => {
    const at = new Date(2030, 0, 5, 9, 4).getTime()
    const e = { id: '1', name: 'npm test', owner: 'o', passed: true, at }
    expect(endText(e, new Date(2030, 0, 5, 23).getTime())).toBe(
      'The heavy step "npm test" has ended at 9:04 AM: passed.'
    )
    expect(endText(e, new Date(2030, 0, 6, 1).getTime())).toContain('at 9:04 AM on Jan 5: passed.')
  })
  /** The app starts again with what its file held: nothing else is known. */
  const restart = async (disk: string, over: object) => {
    vi.resetModules()
    const fresh = await import('./heavy-ended')
    const { noteEnded } = await import('../main/memory/heavy-steps')
    noteEnded([over])
    const nodes = JSON.parse(disk).nodes as Chat[]
    nodes.forEach((n) => Object.assign(n, { state: 'Idle', restored: false }))
    return async (chat: boolean | undefined) => {
      const said: string[] = []
      const host = {
        open: () => true,
        say: (_: Chat, text: string) => said.push(text),
        log: (l: string) => fake.log.push(l),
        saved: () => Promise.resolve(),
        shown: () => Promise.resolve(chat)
      }
      for (let i = 0; i < 5; i++) {
        fresh.tellEnds(nodes, host, Date.now() + 60000 + i * 2000)
        await vi.advanceTimersByTimeAsync(0)
      }
      return said
    }
  }
  const disk = (nodes: Chat[]) => JSON.stringify(saveBoard({ nodes, areas: [], run: 'r' }))
  it('comes once when it ended while the app was closed, and not after the next start', async () => {
    const nodes = team()
    const { id } = open(nodes)
    const over = end(nodes[1], id)
    const second = JSON.parse(disk(nodes)).nodes as Chat[]
    const again = open(second)
    line(50, [], [over])
    await again.pass(4000)
    expect(fake.asked).toEqual([`Water: ${TEXT}`])
    const look = await restart(disk(second), over)
    expect(await look(undefined)).toEqual([])
    expect(fake.log).toEqual([])
  })
  it('is saved before it is said, and a kill in between neither doubles nor loses it', async () => {
    const nodes = team()
    let write = () => undefined as void
    const { pass, id } = open(nodes, () => new Promise<void>((done) => (write = done)))
    const before = disk(nodes)
    const over = end(nodes[1], id)
    line(40, [], [over])
    await pass(6000)
    // Not in the file yet: not said, and the next start hears it from its host.
    expect(fake.asked).toEqual([])
    expect(await (await restart(before, over))(undefined)).toEqual([TEXT])
    const file = disk(nodes)
    write()
    await pass(2000)
    expect(fake.asked).toEqual([`Water: ${TEXT}`])
    // Killed now, the file only knows that it was about to be said: the chat decides.
    expect(await (await restart(file, over))(true)).toEqual([])
    expect(await (await restart(file, over))(false)).toEqual([TEXT])
    expect(await (await restart(file, over))(undefined)).toEqual([])
    expect(fake.log).toEqual([
      `heavy step npm test (${id}) passed, not told: its chat shows it already`,
      `heavy step npm test (${id}) passed, not told: the app was stopped while it said it`
    ])
  })
  it('after a kill the saved chat of the agent is looked at', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'ends-'))
    vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', folder)
    mkdirSync(join(folder, 'projects'))
    const nodes = team()
    for (const [i, content] of [`Before.\n${TEXT}`, 'Something else'].entries()) {
      const n = nodes[i + 1]
      const session = `11111111-2222-4333-8444-00000000000${i}`
      const path = join(folder, 'projects', `${session}.jsonl`)
      const said = { type: 'user', timestamp: new Date().toISOString(), message: { content } }
      writeFileSync(path, `${JSON.stringify(said)}\n`)
      Object.assign(n, { agent: 'claude', callers: ['w'], transcript: { session, path } })
      const over = end(n, `${Date.now()}${String(++step).padStart(6, '0')}`)
      n.stepEnds = [{ ...over, owner: 'w', out: { at: Date.now(), line: TEXT } }]
    }
    const { host } = open(nodes)
    await vi.waitFor(() => {
      host.team.tick()
      expect([nodes[1].stepEnds, nodes[2].stepEnds]).toEqual([undefined, undefined])
    })
    expect(fake.asked).toEqual([`Roses: ${TEXT}`])
    expect(fake.log).toEqual([expect.stringContaining('its chat shows it already')])
    vi.unstubAllEnvs()
    rmSync(folder, { recursive: true, force: true })
  })
  it('goes to nobody when its agent was closed, replaced, or is unknown: the log says so', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    const [, water, roses] = nodes
    const [a, b] = [end(water, `${id}a`), end(roses, `${id}b`)]
    water.archived = true
    roses.callers = ['another']
    line(40, [], [a, b])
    await pass(34000)
    expect(fake.asked).toEqual([])
    expect(fake.log).toEqual([
      `heavy step npm test (${id}a) passed, not told: its agent is closed`,
      `heavy step npm test (${id}b) passed, not told: no agent here started it`
    ])
  })
  it('is tried again after a refusal of the moment', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    fake.refuse = REFUSAL
    line(40, [], [end(nodes[1], id)])
    await pass(6000)
    fake.refuse = ''
    nodes[1].state = 'Idle'
    await pass(20000)
    expect(fake.asked).toEqual([`Water: ${TEXT}`])
    expect(fake.log).toEqual([])
  })
  it('many ends come ten at a time, each once', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    const ends = Array.from({ length: 23 }, (_, i) =>
      end(nodes[1], `${id}-${i}`, { name: `test${i}` })
    )
    line(40, [], ends)
    for (let i = 0; i < 6; i++) {
      nodes[1].state = 'Idle'
      await pass(20000)
    }
    expect(fake.asked.map((text) => text.split('\n').length)).toEqual([10, 10, 3])
    expect(fake.asked.join('\n').match(/"test\d+"/g)).toEqual(ends.map((e) => `"${e.name}"`))
    expect(nodes[1].stepEnds).toBeUndefined()
  })
  it('is written down after a number of refusals', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    fake.refuse = REFUSAL
    line(40, [], [end(nodes[1], id)])
    await pass(400000)
    expect(fake.log).toEqual([`heavy step npm test (${id}) passed, not told: Error: ${REFUSAL}`])
    expect(nodes[1].stepEnds).toBeUndefined()
  })
  it('is not tried again after an error that may have come after the writing', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    fake.refuse = 'write EPIPE'
    line(40, [], [end(nodes[1], id)])
    await pass(4000)
    fake.refuse = ''
    nodes[1].state = 'Idle'
    await pass(20000)
    expect(fake.asked).toEqual([])
    expect(fake.log).toEqual([`heavy step npm test (${id}) passed, not told: Error: write EPIPE`])
  })
  it('keeps "Test running" at the first look after sleep, and only then', async () => {
    const nodes = team()
    const { host, pass, id } = open(nodes)
    line(40, [row(nodes[1], id)])
    await pass(2000)
    vi.setSystemTime(Date.now() + 13000)
    host.team.tick()
    expect(nodes[1].step).toBeTruthy()
    await pass(2000)
    expect(nodes[1].step).toBeUndefined()
  })
  it('is not told beside the note about what was cut off with the session', async () => {
    const nodes = team()
    const { pass, id } = open(nodes)
    const job = { observed: 'x', helper: 'Process', state: 'Working' as const }
    const command = 'nohup director orchestration heavy -- npm test &'
    noteCutOff([...nodes, chat('Tests', 'Water', { ...job, command })], nodes[1])
    line(40, [], [end(nodes[1], id, { passed: false, at: Date.now() + 900 })])
    await pass(4000)
    expect(nodes[1].cutOff).toHaveLength(1)
    expect(fake.asked).toEqual([])
    expect(fake.log[0]).toContain('told as cut off')
    // The same program, started after the cut: that one is news.
    const later = `${Date.now()}000000`
    line(40, [], [end(nodes[1], later, { passed: false, log: undefined })])
    await pass(4000)
    expect(fake.asked).toEqual(['Water: The heavy step "npm test" has ended at 3:12 PM: failed.'])
  })
  it('keeps only the programs of what was cut off', () => {
    const n = team()[1]
    const command = 'nohup director orchestration heavy -- /usr/bin/Bash.exe -c "x --token=abc" &'
    noteCutOff([n, chat('Job', 'Water', { observed: 'x', state: 'Working', command })], n)
    expect(n.stepsCut?.programs).toEqual(['bash'])
    expect(heavyPrograms('heavy -- npm test && heavy -- "go" vet; echo heavy')).toEqual([
      'npm',
      'go'
    ])
  })
  it('nothing comes from a host of before', async () => {
    const { pass } = open(team())
    reportJob(40, JSON.stringify({ heavy: [{ pid: 9, project: '/garden', waiting: false }] }))
    await pass(4000)
    expect([fake.asked, fake.log]).toEqual([[], []])
  })
})
