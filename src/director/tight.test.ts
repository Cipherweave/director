import { describe, expect, it } from 'vitest'
import type { Computer } from '../shared/agent-map/resources'
import { calm, short, tighten, took, type Helper, type Tight } from './tight'

const gib = 1024 ** 3
const pc = (at: number, ubuntu: number, windows = 20 * gib, left = 80, more = {}): Computer => ({
  at,
  memory: { total: 10 * gib, free: ubuntu },
  wsl: { total: 10 * gib, free: ubuntu },
  windows: { total: 24 * gib, free: windows },
  limits: [
    { account: 'Claude', window: '5 hours', left, reset: 5000000, at, stale: false, ...more }
  ],
  agents: []
})
const helper = (id: string, start: number, more: Partial<Helper> = {}): Helper => ({
  id,
  start,
  agent: 'claude',
  side: 'ubuntu',
  open: true,
  resting: true,
  ...more
})
/** The rules run every ten seconds over readings; what they did, and when. */
function run(
  seconds: number,
  team: Helper[],
  read: (t: number) => Computer,
  fits: (t: number) => boolean = () => false,
  from: Tight = calm()
) {
  let state = from
  const log: string[] = []
  for (let t = 0; t <= seconds; t += 10) {
    const out = tighten(state, t * 1000, read(t * 1000), team, () => fits(t))
    state = out.state
    for (const h of out.hold) {
      team.find((x) => x.id === h.id)!.open = false
      log.push(`${t} hold ${h.id} ${h.why}`)
    }
    if (out.resume) {
      team.find((x) => x.id === out.resume)!.open = true
      log.push(`${t} resume ${out.resume}`)
    }
    if (out.tell) {
      log.push(`${t} tell`)
    }
  }
  return { log, state }
}

describe('memory is short', () => {
  it('a hog: one helper rests after 30 s, the newest, and goes on after two minutes of room', () => {
    const team = [helper('old', 1), helper('new', 9)]
    const hog = (t: number) => pc(t, t >= 20000 && t < 80000 ? 2 * gib : 6 * gib)
    const { log } = run(400, team, hog, (t) => t >= 80)
    expect(log).toEqual(['50 hold new memory', '200 resume new'])
  })
  it('a short dip holds nobody', () => {
    const team = [helper('a', 1)]
    expect(run(200, team, (t) => pc(t, t === 20000 ? gib : 6 * gib)).log).toEqual([])
  })
  it('one per minute, never one inside a command or one that asks the person', () => {
    const team = [
      helper('a', 1),
      helper('b', 2),
      helper('busy', 3, { resting: false }),
      helper('asks', 4, { asks: true })
    ]
    const { log } = run(200, team, (t) => pc(t, gib))
    expect(log).toEqual(['30 hold b memory', '90 hold a memory', '150 tell'])
  })
  it('closes none when all are inside a command, and says it once', () => {
    const team = [helper('a', 1, { resting: false }), helper('b', 2, { resting: false })]
    expect(run(300, team, (t) => pc(t, gib)).log).toEqual(['30 tell'])
  })
  it('names the newest that goes from step to step, before an older one that happens to be free', () => {
    const team = [helper('old', 1), helper('new', 9, { resting: false, quick: true })]
    const state = { ...calm(), low: 0 }
    const out = tighten(state, 30000, pc(30000, gib), team, () => false)
    expect([out.hold, out.due.map((h) => h.id), out.tell]).toEqual([[], ['new'], undefined])
    const after = took(out.state, out.due[0])
    expect(after.holds.map((h) => h.id)).toEqual(['new'])
    // And then nobody else for a minute.
    const next = tighten(after, 40000, pc(40000, gib), team, () => false)
    expect([next.hold, next.due]).toEqual([[], []])
  })
  it('all inside a command: the first that is through with it', () => {
    const team = [helper('a', 1, { resting: false }), helper('b', 2, { resting: false })]
    const out = tighten({ ...calm(), low: 0 }, 30000, pc(30000, gib), team, () => false)
    expect(out.hold).toEqual([])
    expect(out.due.map((h) => h.id)).toEqual(['b', 'a'])
  })
  it('leaves a helper alone for ten minutes after it went on', () => {
    const team = [helper('a', 1)]
    const state = { ...calm(), back: { a: 0 } }
    const { log } = run(700, team, (t) => pc(t, gib), undefined, state)
    expect(log).toEqual(['30 tell', '600 hold a memory'])
  })
  it('does nothing on an old reading', () => {
    expect(run(300, [helper('a', 1)], () => pc(0, gib)).log).toEqual([])
  })
  it('lets the person open one again: it is not held twice in a row', () => {
    const team = [helper('a', 1)]
    const { state } = run(30, team, (t) => pc(t, gib))
    team[0].open = true
    const out = tighten(state, 120000, pc(120000, gib), team, () => false)
    expect(out.hold).toEqual([])
    expect(out.state.holds).toEqual([])
  })
})

describe('Windows and Ubuntu apart', () => {
  it('a full Windows holds helpers in Ubuntu only when half the reserve is gone', () => {
    expect(short(pc(0, 6 * gib, 1.5 * gib), 'ubuntu')).toBe(false)
    expect(short(pc(0, 6 * gib, 1.5 * gib), 'own')).toBe(true)
    expect(short(pc(0, 6 * gib, 1.2 * gib), 'ubuntu')).toBe(true)
  })
  it('a full Ubuntu leaves a helper on Windows alone', () => {
    const team = [helper('win', 9, { side: 'own' }), helper('linux', 1)]
    expect(run(40, team, (t) => pc(t, gib)).log).toEqual(['30 hold linux memory'])
  })
})

describe('a plan is nearly used up', () => {
  it('holds its helpers at 5%, and goes on ten seconds apart when its window starts again', () => {
    const team = [
      helper('a', 1),
      helper('b', 2),
      helper('busy', 3, { resting: false }),
      helper('other', 4, { agent: 'codex' })
    ]
    const read = (t: number) => pc(t, 6 * gib, 20 * gib, t < 100000 ? 4 : 100)
    const { log } = run(200, team, read, () => true)
    expect(log).toEqual(['0 hold a limits', '0 hold b limits', '100 resume a', '110 resume b'])
  })
  it('one in a step is due, and only then held', () => {
    const team = [helper('busy', 3, { resting: false })]
    const out = tighten(calm(), 0, pc(0, 6 * gib, 20 * gib, 4), team, () => false)
    expect([out.hold, out.due.map((h) => [h.id, h.why])]).toEqual([[], [['busy', 'limits']]])
  })
  it('holds nobody at 14%: there only new starts stop', () => {
    const team = [helper('a', 1)]
    expect(run(100, team, (t) => pc(t, 6 * gib, 20 * gib, 14)).log).toEqual([])
  })
  it('lets the person open one again although the plan is nearly empty', () => {
    const team = [helper('a', 1)]
    const read = (t: number) => pc(t, 6 * gib, 20 * gib, 4)
    const { state } = run(20, team, read)
    expect(state.holds).toHaveLength(1)
    team[0].open = true
    expect(tighten(state, 60000, read(60000), team, () => false).hold).toEqual([])
  })
  it('goes on by the clock when no newer number came', () => {
    const team = [helper('a', 1)]
    const read = (t: number) => pc(t, 6 * gib, 20 * gib, 4, { reset: 50000, stale: t > 0 })
    expect(run(80, team, read, () => true).log).toEqual(['0 hold a limits', '50 resume a'])
  })
})
