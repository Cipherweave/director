import { describe, expect, it } from 'vitest'
import { briefPath, buildHandover, freshConversation, PERSON, type Turn } from './handover-data'
import type { Chat } from './shared'

const node = (name: string, parent: string | null, extra: Partial<Chat> = {}) =>
  ({
    id: name,
    parent,
    name,
    agent: 'claude',
    model: '',
    state: 'Idle',
    line: '',
    start: 1000,
    depth: parent ? 1 : 0,
    messages: [],
    ...extra
  }) as Chat
const base = (turns: Turn[], extra = {}) => {
  const director = node('Director', null, { reported: { model: 'claude-fable-5-2' } })
  const manager = node('Director app', 'Director', {
    state: 'Working',
    kept: true,
    conversation: 'sess-1',
    messages: [
      { from: 'Director', text: 'Read /work/notes/garden-plan.md and print every page of it.' },
      { from: 'Director app', text: 'Using Bash', tool: true },
      { from: 'Director app', text: 'Labels are glued; folding both boxes next.' }
    ]
  })
  const sub = node('Fix the footer', 'Director app', {
    observed: 'a1',
    state: 'Working',
    line: 'Reading footer.css',
    depth: 2
  })
  const gone = node('Old helper', 'Director', { archived: true, start: 5, state: 'Done' })
  return buildHandover({
    node: director,
    nodes: [director, manager, sub, gone],
    areas: [
      {
        id: 's',
        name: 'Director app',
        manager: 'Director app',
        checks: [
          {
            id: '1',
            text: 'Kettle keeps water warm',
            state: 'doing',
            progress: 'Rewriting',
            assignee: 'Director app',
            revision: 1
          },
          { id: '2', text: 'Rows', state: 'done', completed: 5, revision: 1 }
        ]
      }
    ],
    folder: '/work/project',
    model: 'claude-fable-5-2',
    turns,
    notes: 'I am fixing Reload. Owed: the limits panel.',
    transcript: '/home/u/.claude/projects/p/sess-0.jsonl',
    memory: '/home/u/.claude/projects/p/memory',
    fullHistory: '/data/history-x.json',
    confirmation: 'RECEIVED abc',
    ...extra
  })
}
const chat: Turn[] = [
  { from: PERSON, text: 'Build the map so every agent shows.', at: Date.UTC(2026, 2, 5, 10, 0) },
  { from: 'Director', text: 'On it.' },
  { from: PERSON, text: 'Reload is broken. Fix it first.' },
  { from: 'Director', text: 'Found the cause.' }
]

describe('what a reloaded session is told', () => {
  it('carries the goal, the last asks, the open work, the team and the checklist', () => {
    const h = base(chat)
    expect(h.confirmation).toBe('RECEIVED abc')
    expect(h.goal).toBe('Build the map so every agent shows.')
    expect(h.lastAsksOfThePerson.map((a) => a.text)).toEqual([
      'Build the map so every agent shows.',
      'Reload is broken. Fix it first.'
    ])
    expect(h.lastAsksOfThePerson[0].at).toBe('2026-03-05 10:00')
    expect(h.openWorkInYourOwnWords).toMatch(/Owed: the limits panel/)
    expect(h.you).toEqual({ name: 'Director', folder: '/work/project', model: 'Fable 5.2' })
    expect(h.team).toEqual([
      {
        name: 'Director app',
        startedBy: 'Director',
        state: 'Working',
        session: 'sess-1',
        task: 'Read /work/notes/garden-plan.md and print every page of it.',
        brief: '/work/notes/garden-plan.md',
        lastReport: 'Labels are glued; folding both boxes next.'
      },
      {
        name: 'Fix the footer',
        startedBy: 'Director app',
        runsInsideOldSession: true,
        state: 'Working',
        lastReport: 'Reading footer.css'
      }
    ])
    expect(h.checklist).toEqual([
      {
        section: 'Director app',
        manager: 'Director app',
        items: [
          {
            text: 'Kettle keeps water warm',
            state: 'doing',
            by: 'Director app',
            progress: 'Rewriting'
          },
          { text: 'Rows', state: 'done' }
        ]
      }
    ])
    expect(h.files).toEqual({
      fullHistory: '/data/history-x.json',
      previousTranscript: '/home/u/.claude/projects/p/sess-0.jsonl',
      memoryFolder: '/home/u/.claude/projects/p/memory'
    })
    expect(h.lastTurns).toHaveLength(4)
  })
  it('uses the first ask of the whole chat when only its end was read', () => {
    const h = base(chat.slice(2), { first: { from: PERSON, text: 'The very first ask.' } })
    expect(h.goal).toBe('The very first ask.')
  })
  it('stays bounded for a chat of thousands of long turns', () => {
    const long: Turn[] = Array.from({ length: 4000 }, (_, i) => ({
      from: i % 2 ? 'Director' : PERSON,
      text: `Turn ${i} ${'words '.repeat(900)}`
    }))
    const h = base(long, { notes: 'x'.repeat(20000), earlier: 'y'.repeat(20000) })
    expect(Buffer.byteLength(JSON.stringify(h))).toBeLessThanOrEqual(60 * 1024)
    expect(h.lastTurns.at(-1)?.text.startsWith('Turn 3999')).toBe(true)
    expect(h.lastAsksOfThePerson).toHaveLength(12)
    expect(h.goal?.startsWith('Turn 0')).toBe(true)
  })
  it('finds the brief a helper was given', () => {
    expect(briefPath('Read /a/b/BRIEF.md and do that job.')).toBe('/a/b/BRIEF.md')
    expect(briefPath('See "~/notes/plan.txt", then start')).toBe('~/notes/plan.txt')
    expect(briefPath('Fix the footer')).toBeUndefined()
  })
})

describe('a tab that takes over another conversation', () => {
  it('keeps nothing of the earlier one', () => {
    const n = node('Director', null, {
      messages: [{ from: 'You', text: 'Hey' }],
      steps: ['Using Bash'],
      history: { session: 'old', path: '/x', end: 9 },
      transcript: { session: 'old', path: '/x' },
      transcriptCursor: { session: 'old', bytes: 9 },
      eventIds: ['a'],
      context: 80,
      reported: { model: 'claude-opus-5-5' },
      reloadError: 'x'
    })
    freshConversation(n)
    expect(n.messages).toEqual([])
    for (const key of [
      'steps',
      'history',
      'transcript',
      'transcriptCursor',
      'eventIds',
      'context',
      'reported',
      'reloadError'
    ] as const) {
      expect(n[key]).toBeUndefined()
    }
  })
})

it('reads only those it names, however many have gone before', () => {
  const top = node('Top', null)
  let read = 0
  const nodes = [top]
  for (let i = 0; i < 500; i++) {
    const x = node(`h${i}`, i % 7 ? 'Top' : (nodes.at(-1)?.id ?? 'Top'), { archived: i % 3 > 0 })
    Object.defineProperty(x, 'messages', {
      get() {
        read++
        return [{ from: 'Top', text: `job ${i}` }]
      }
    })
    nodes.push(x)
  }
  const { team } = buildHandover({
    node: top,
    nodes,
    areas: [],
    folder: '/work',
    model: '',
    turns: [],
    notes: '',
    fullHistory: '',
    confirmation: ''
  })
  expect(team.map((x) => x.name)).toEqual(nodes.slice(-30).map((x) => x.name))
  expect(team[29]).toMatchObject({ startedBy: 'Top', task: 'job 499' })
  expect(read).toBeLessThanOrEqual(60)
})
