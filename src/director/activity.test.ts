import { describe, expect, it } from 'vitest'
import { activity, doing, title } from './activity'

describe('the one title of a step', () => {
  it('names a command by its description, else in plain words, never by the command', () => {
    expect(title('Bash', { description: 'Check what survived the restart', command: 'ls' })).toBe(
      'Check what survived the restart'
    )
    expect(title('Bash', { command: '\n# set up\ncd /repo && npm test\nnpm run lint' })).toBe(
      'Run the tests'
    )
    expect(title('Bash', {})).toBe('Run a command')
    const secret = `curl -H "Authorization: ${'a1B2'.repeat(10)}" x`
    expect(title('Bash', { command: secret })).toBe('Run a command')
    expect(title('Bash', { command: 'ls', description: secret })).toBe(
      'curl -H "Authorization: …" x'
    )
  })
  it('names file tools by action and file name, searches by what they look for', () => {
    expect(title('Edit', { file_path: '/repo/src/director/program.ts' })).toBe('Edit program.ts')
    expect(title('Read', { file_path: 'C:\\notes\\REVIEW2C.md' })).toBe('Read REVIEW2C.md')
    expect(title('Write', { file_path: '/a/b.txt' })).toBe('Write b.txt')
    expect(title('fileChange', { path: '/a/x.ts\n/a/y.ts' })).toBe('Edit 2 files')
    expect(title('Grep', { pattern: 'footer' })).toBe('Search for footer')
    expect(title('Glob', { pattern: '**/*.css' })).toBe('Find **/*.css')
    expect(title('WebSearch', { query: 'electron 45' })).toBe('Search the web for electron 45')
    expect(title('WebFetch', { url: 'https://www.example.com/a' })).toBe('Read example.com')
  })
  it('names a helper start by its name, and gives every other tool words', () => {
    expect(
      title('Agent', { description: 'Fix the footer', subagent_type: 'general-purpose' })
    ).toBe('Fix the footer')
    expect(title('Task', {})).toBe('Start a helper')
    expect(title('TodoWrite', { todos: [] })).toBe('Update the to-do list')
    expect(title('ExitPlanMode')).toBe('Exit plan mode')
    expect(title('mcp__claude-in-chrome__read_page')).toBe('Read page')
    expect(title('LSP')).toBe('Use LSP')
    expect(title('mcp__claude-in-chrome__navigate')).toBe('Navigate')
    for (const name of [
      'Bash',
      'Read',
      'Edit',
      'Grep',
      'Agent',
      'WebFetch',
      'Skill',
      'Tool',
      'tool'
    ]) {
      expect(title(name)).not.toBe(name)
    }
  })
  it('says what it is doing for the line above the composer, and the row carries the title', () => {
    expect(doing('Bash', { description: 'Check the logs' })).toBe('Check the logs')
    expect(doing('Bash', { command: 'cat a.log' })).toBe('Running a command')
    expect(doing('Edit', { file_path: '/x/program.ts' })).toBe('Editing program.ts')
    expect(doing('Grep', { pattern: 'footer' })).toBe('Searching for footer')
    expect(doing('Agent', { description: 'Fix the footer' })).toBe('Waiting for Fix the footer')
    expect(activity('Bash', { description: 'Run the tests', command: 'npm test' })).toEqual({
      note: 'Run the tests',
      doing: 'Run the tests',
      command: 'npm test'
    })
  })
})
