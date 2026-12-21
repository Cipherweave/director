import { describe, expect, it } from 'vitest'
import { activity, title } from './activity'
import { plainCommand } from './plain-command'

describe('a command without a description', () => {
  it("says what the app's own commands did, with the name of the other agent", () => {
    const at = 'director orchestration'
    for (const [command, words] of [
      [`${at} manager-message --name "Harbor site" --spec "Hi"`, 'Sent a message to Harbor site'],
      [`cd /x && ${at} worker-message --spec 'Hi' --name 'Docs'`, 'Sent a message to Docs'],
      [
        `/bin/bash -lc "${at} manager-message --name \\"Harbor site\\" --spec \\"Hi\\""`,
        'Sent a message to Harbor site'
      ],
      [`"/opt/app/director" orchestration manager-reload --name Docs`, 'Reloaded Docs'],
      [
        `${at} manager-message --name "Söker's färger 网站" --spec "Hi"`,
        "Sent a message to Söker's färger 网站"
      ],
      [`${at} manager-message --name "$N" --spec "Hi"`, 'Sent a message to another agent'],
      [`${at} worker-start --task-title "Review" --spec "Check"`, 'Started Review'],
      [`${at} worker-done --result "All good"`, 'Reported its result'],
      [`${at} task-update --note "Half way"`, 'Noted its progress'],
      [`${at} checklist --json`, 'Read the checklist'],
      [`${at} checklist --done "Footer" --proof "Seen"`, 'Updated the checklist'],
      [`${at} team --json`, 'Looked at the team']
    ]) {
      expect(plainCommand(command), command).toBe(words)
    }
  })
  it('gives every other command a plain title, and keeps the command for the details', () => {
    expect(plainCommand('cd /repo && npx vitest run a.test.ts')).toBe('Run the tests')
    expect(plainCommand(`bash -lc 'rg -n footer src'`)).toBe('Search the files')
    expect(plainCommand('powershell.exe -NoProfile -Command "Get-ChildItem C:\\Docs"')).toBe(
      'Look through the files'
    )
    expect(plainCommand('# look\ncat notes.md')).toBe('Read a file')
    expect(plainCommand('F=1; for x in 1 2; do echo $x; done')).toBe('Run a command')
    expect(plainCommand('')).toBe('Run a command')
    expect(activity('exec_command', { command: 'git status' })).toMatchObject({
      note: 'Use Git',
      command: 'git status'
    })
    expect(title('Bash', { command: 'git status', description: 'See what changed' })).toBe(
      'See what changed'
    )
  })
})
