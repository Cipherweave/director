// A large made-up team at work, as big as a real one gets: about 20 MB in the store.
import type { Board, Chat, View } from '../shared'

const words = (length: number, seed: number) =>
  `${seed} ${'Generated sample words for the measurement. '.repeat(Math.ceil(length / 44))}`.slice(
    0,
    length
  )
const LIVE = 30
const FINISHED = 400

function agent(i: number, now: number): Chat {
  const live = i < LIVE
  const parent = i ? `agent-${i < 6 ? 0 : 1 + (i % 5)}` : null
  const name = i ? `Worker ${i}` : 'Director'
  const said = i === 0 ? 1500 : live ? 350 : 45
  return {
    id: `agent-${i}`,
    name,
    parent,
    agent: i % 4 ? 'claude' : 'codex',
    model: 'demo',
    kept: i < 6,
    state: live ? 'Working' : 'Done',
    archived: !live,
    line: 'Working on the sample',
    start: now - 9e6 + i,
    end: live ? undefined : now - 1e6,
    depth: i ? (i < 6 ? 1 : 2) : 0,
    completedTurn: true,
    ready: true,
    interactive: false,
    brief: words(3000, i),
    task:
      i < 6
        ? undefined
        : {
            state: live ? 'open' : 'handed in',
            at: now - 8e6,
            wish: { spec: 'claude', text: words(2500, i), from: parent! }
          },
    result: live
      ? undefined
      : { text: words(2500, i), at: now - 1e6, handed: true, seen: [parent!] },
    answers: live ? undefined : [1, 2].map((k) => ({ text: words(1200, k), at: now - 2e6 })),
    steps: Array.from({ length: 12 }, (_, k) => words(60, k)),
    messages: Array.from({ length: said }, (_, j) =>
      j % 3 === 2
        ? {
            from: name,
            text: words(300, j),
            at: now - (said - j) * 1000,
            tool: true,
            toolId: `t${i}-${j}`,
            result: 'done' as const
          }
        : {
            from: j % 3 ? name : 'You',
            text: words(700, j),
            at: now - (said - j) * 1000,
            typed: j % 3 === 0
          }
    )
  } as Chat
}

export function workingTeam(now = Date.now()): View {
  const areas = Array.from({ length: 8 }, (_, a) => ({
    id: `area-${a}`,
    name: `Subject ${a}`,
    manager: `agent-${1 + (a % 5)}`,
    checks: Array.from({ length: 25 }, (_, i) => ({
      id: `item-${a}-${i}`,
      text: `Generated task ${a} ${i}`,
      why: words(200, i),
      progress: words(120, i),
      revision: 1,
      state: i % 5 === 0 ? ('doing' as const) : i % 3 === 0 ? ('open' as const) : ('done' as const),
      given: [`agent-${6 + ((a * 25 + i) % 24)}`],
      created: now - 1e6,
      updated: now - 1e5 + i
    }))
  }))
  const nodes = Array.from({ length: LIVE + FINISHED }, (_, i) => agent(i, now))
  return {
    board: { run: 'made-up-team', nodes, areas },
    folder: '/tmp/generated-sample-folder',
    selected: 'agent-0',
    available: ['claude'],
    roles: { director: '', manager: '' },
    theme: 'dark'
  } as View
}

/** One moment of its work: an agent says what it does, takes a step, or writes on. */
export function work(board: Board, step: number) {
  const live = board.nodes.slice(0, LIVE)
  const n = live[(step * 7) % live.length]
  n.line = `Reading file ${step}`
  n.heard = Date.now()
  const open = n.messages.at(-1)
  if (open?.result === 'running') {
    open.result = 'done'
    open.ended = Date.now()
  } else {
    n.messages.push({
      from: n.name,
      text: `Step ${step}`,
      at: Date.now(),
      tool: true,
      toolId: `s${step}`,
      result: 'running'
    })
  }
  const first = live[0]
  if (step % 60 === 0) {
    first.messages.push({ from: first.name, text: '', at: Date.now(), partial: true })
  }
  const writing = first.messages.findLast((m) => m.partial)
  if (writing) {
    writing.text += 'and so it goes on '
  }
  if (step % 25 === 0) {
    const item = board.areas[(step / 25) % board.areas.length].checks[0]
    item.progress = `Now at step ${step}`
    item.updated = Date.now()
  }
}
