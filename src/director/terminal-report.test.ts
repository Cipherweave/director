import { expect, it } from 'vitest'
import type { Chat } from './shared'
import { terminalReport } from './terminal-report'

it('reports a silent host exit without guessing the program’s exit code', () => {
  const n = { id: 'a', agent: 'claude', parent: null } as Chat
  const report = terminalReport(n, '/demo', 'token', 'session')
  expect(report.ended('', 1)).toBe(
    'The terminal host exited with code 1. The program’s exit code is unavailable.'
  )
  expect(n.terminalIssue).toMatchObject({ output: '', exitCode: undefined })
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

it('distinguishes an observed clean chat exit from a missing or failed exit', () => {
  const n = { id: 'a', agent: 'claude', parent: null } as Chat
  const report = terminalReport(n, '/demo', 'token', 'session')
  expect(report.cleanExit()).toBe(false)
  report.fate('{"ended":{"code":1}}')
  expect(report.cleanExit()).toBe(false)
  report.fate('{"ended":{"code":0}}')
  expect(report.cleanExit()).toBe(true)
})
