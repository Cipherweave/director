import { expect, it } from 'vitest'
import { noteRunning, reloadWork } from './earlier-chat'
import { assignments, reloadNote } from './readback'
import { world } from './team-world'

it('hands over the entire timer prompt and watch command even when other details are shortened', async () => {
  const { d, board } = world()
  d.conversation = 'test-reload-running'
  const text = 'Review the draft. '.repeat(90).slice(0, 1500)
  const command = `tail -f "watch.log"\n# ${'z'.repeat(1500)}`
  noteRunning(d.conversation, [
    { kind: 'timer', name: '0 9 * * *', text },
    { kind: 'program', name: 'Watch', text: command }
  ])
  try {
    const { prompt } = reloadNote(
      { ...assignments(board, d), job: 'x'.repeat(6000) },
      { owed: ['y'.repeat(4700)], decisions: [], rules: [] },
      { work: await reloadWork(d, '/work'), file: '/mock/notes', history: '/mock/history' }
    )
    expect(prompt.includes(text)).toBe(true)
    expect(prompt.includes(JSON.stringify(command))).toBe(true)
    expect(prompt.length).toBeLessThanOrEqual(15000)
  } finally {
    noteRunning(d.conversation)
  }
})

it('gives a job text that cannot fit whole beside the note, and names its old transcript line', () => {
  const { d, board } = world()
  const source = '/mock/old.jsonl, line 42'
  const text = 'a'.repeat(20000)
  const { prompt, rest } = reloadNote(
    assignments(board, d),
    { owed: [], decisions: [], rules: [] },
    { work: [{ name: 'Timer', text, source }], file: '/mock/notes', history: '/mock/history' }
  )
  expect(prompt).toContain('The rest of your notes')
  expect(prompt.length).toBeLessThanOrEqual(15000)
  expect(rest.join('\n')).toContain(source)
  expect(
    rest
      .filter((row) => row.startsWith('> '))
      .map((row) => row.slice(2))
      .join('')
  ).toBe(text)
})
