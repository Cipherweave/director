// A Reload never fails because an agent has much to do: what a note cannot hold comes whole beside it.
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { noteRunning } from './earlier-chat'
import { record } from './handover-record'
import { manager, world } from './team-world'
import type { View } from './shared'

const words = (text: string, most: number) =>
  text
    .repeat(Math.ceil(most / text.length))
    .slice(0, most)
    .trim()
/** As much as a Director had whose Reload failed twice: 15 rows, 15 agents, four timers, eight commands. */
function busy(agent: 'claude' | 'codex' = 'claude') {
  const rows = Array.from({ length: 15 }, (_, i) => ({
    id: `c${i}`,
    text: `Row ${i} ${words('water the long bed by the wall. ', 170)}`,
    state: 'doing' as const,
    revision: 1,
    progress: `Progress ${i} ${words('two of nine rows are watered now. ', 480)} end${i}`
  }))
  const team = Array.from({ length: 15 }, (_, i) =>
    manager(`H${i}`, {
      brief: `Job ${i} ${words('look after the pots and say when they are dry. ', 900)} end${i}`
    })
  )
  const { d, board } = world(...team)
  Object.assign(d, { agent, depth: 0, conversation: `large-${agent}` })
  board.areas = [{ id: 'a', name: 'Garden', checks: rows }] as unknown as View['board']['areas']
  const running = [
    ...Array.from({ length: 8 }, (_, i) => ({
      kind: 'program' as const,
      name: `Watch ${i}`,
      text: `tail -f "log ${i}"\n# ${words('until the bed is dry ', 390)} end${i}`
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      kind: 'timer' as const,
      name: `${i} 9 * * *`,
      text: `Look at bed ${i}. ${words('Then say what is dry. ', 380)} end${i}`
    }))
  ]
  if (agent === 'claude') {
    noteRunning(d.conversation!, running)
  }
  const root = mkdtempSync(join(tmpdir(), 'reload-large-'))
  const notes = {
    owed: [words('Tell Mara which bed is dry. ', 1300)],
    decisions: [words('The pots stay outside. ', 580)],
    rules: [words('Never cut the roses. ', 600)]
  }
  const view = { board, folder: '/', roles: {} } as unknown as View
  const role = words('You are the Director of this garden. ', 3300)
  return { rows, team, running: agent === 'claude' ? running : [], root, notes, d, view, role }
}

it.each(['claude', 'codex'] as const)(
  'hands over everything of a very busy %s, each word of it',
  async (agent) => {
    const { rows, team, running, root, notes, d, view, role } = busy(agent)
    const { prompt, names } = await record(view, d, root, 'next', notes, role)
    const beside = readdirSync(root)
      .filter((name) => name.endsWith('.md'))
      .toSorted()
    // Claude takes files with a message; Codex gets the words themselves.
    expect(beside.length > 0).toBe(agent === 'claude')
    expect(beside.toSorted()).toEqual(names.toSorted())
    beside.forEach((name) => expect(prompt).toContain(`/${name}"`))
    const all = [prompt, ...beside.map((name) => readFileSync(join(root, name), 'utf8'))].join('\n')
    for (const text of [
      ...rows.flatMap((r) => [r.text, r.progress]),
      ...notes.owed,
      ...notes.decisions,
      ...notes.rules,
      role
    ]) {
      expect(all).toContain(text)
    }
    // What an agent of its team was told may be shortened in the note: it says so, and where all of it is.
    const saved = JSON.parse(readFileSync(join(root, 'handover-next.json'), 'utf8'))
    expect(saved.facts.helpers.map((h: { job: string }) => h.job)).toEqual(team.map((h) => h.brief))
    expect(prompt).toContain('handover-next.json')
    for (const line of running.flatMap((r) => r.text.split('\n'))) {
      expect(all.includes(line) || all.includes(JSON.stringify(line).slice(1, -1))).toBe(true)
    }
    if (agent === 'claude') {
      expect(prompt.length).toBeLessThanOrEqual(16000)
    }
    expect(prompt.trim().endsWith('Reply with only this line: Reloaded, ready.')).toBe(true)
  }
)

it('keeps everything in the note itself when it fits, and writes no file beside it', async () => {
  const { d, board } = world(manager('H'))
  Object.assign(d, { depth: 0, conversation: 'small' })
  const root = mkdtempSync(join(tmpdir(), 'reload-small-'))
  const view = { board, folder: '/', roles: {} } as unknown as View
  const { prompt, names } = await record(
    view,
    d,
    root,
    'n',
    { owed: [], decisions: [], rules: [] },
    ''
  )
  expect(names).toEqual([])
  expect(prompt).not.toContain('The rest of your notes')
  expect(readdirSync(root).filter((name) => name.endsWith('.md'))).toEqual([])
})

it('gives a timer whole whose text alone is longer than a note', async () => {
  const { d, board } = world()
  Object.assign(d, { depth: 0, conversation: 'long-timer' })
  const text = Array.from(
    { length: 900 },
    (_, i) => `Step ${i}: water bed ${i} and write it down.`
  ).join('\n')
  noteRunning('long-timer', [{ kind: 'timer', name: '0 9 * * *', text }])
  const root = mkdtempSync(join(tmpdir(), 'reload-timer-'))
  const view = { board, folder: '/', roles: {} } as unknown as View
  const { names } = await record(view, d, root, 'n', { owed: [], decisions: [], rules: [] }, '')
  const said = names
    .map((name) => readFileSync(join(root, name), 'utf8'))
    .join('\n')
    .split('\n')
    .filter((line) => line.startsWith('> '))
    .map((line) => line.slice(2))
  expect(said.join('\n')).toContain(text)
})
