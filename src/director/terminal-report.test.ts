import { describe, expect, it } from 'vitest'
import type { Chat } from './shared'
import { earlyExit, terminalReport } from './terminal-report'

describe('a terminal host that dies at once', () => {
  it('is worth one more start: non zero, within two seconds, nothing shown, no program exit code', () => {
    expect(earlyExit('', 1, true, 120)).toBe(true)
    expect(earlyExit(' \r\n', 1, true, 1900)).toBe(true)
  })
  it('is not retried when it ran longer, showed something, ended cleanly, or the program itself ended', () => {
    expect(earlyExit('', 1, true, 2000)).toBe(false)
    expect(earlyExit('Claude Code', 1, true, 120)).toBe(false)
    expect(earlyExit('', 0, true, 120)).toBe(false)
    expect(earlyExit('', null, true, 120)).toBe(false)
    expect(earlyExit('', 1, false, 120)).toBe(false)
  })
})

it('says plainly that there is no internet, in the words Claude Code leaves when it ends', () => {
  const n = { id: 'a', agent: 'claude', parent: null } as Chat
  const report = terminalReport(n, '/demo', 'token', 'session')
  report.diagnostic('helper: program exit (1)')
  const left =
    'Unable\u001b[8Gto connect to Anthropic services\r\n\r\nFailed to connect to api.anthropic.com: EAI_AGAIN'
  expect(report.ended(left, 1)).toBe('Claude could not reach the internet.')
  expect(n.terminalIssue).toBeUndefined()
  expect(report.ended('Something else went wrong', 1)).toBe('The program exited with code 1.')
  expect(n.terminalIssue).toBeDefined()
})
