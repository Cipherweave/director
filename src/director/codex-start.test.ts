import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { programScreen } from './program-screen'
import { terminalDialog } from './terminal-dialog'
import { options, programOf } from './program-options'
import { codexThreadPermissions } from './codex-review'
import { claudeMcpConfig } from './director-mcp'
import type { Chat } from './shared'

it('permits only the Director tool for Claude team commands', () => {
  const args = options({ agent: 'claude', depth: 1 } as Chat, 'demo', '/demo')
  const start = args.indexOf('--mcp-config')
  expect(args.slice(start, start + 4)).toEqual(claudeMcpConfig('/demo'))
  expect(args[start + 3]).toBe('mcp__director_session__orchestration')
  expect(JSON.parse(args[start + 1])).toEqual({
    mcpServers: {
      director_session: {
        command: resolve(process.env.DIRECTOR_MAP_ROOT!, '../bin/shell-host'),
        args: ['--director-mcp']
      }
    }
  })
  expect(args).not.toContain('--dangerously-skip-permissions')
})

it.each([true, false])(
  'scopes team consent while preserving extra permission review (%s)',
  (automatic) => {
    const args = options(
      { agent: 'codex', depth: 1 } as Chat,
      'demo',
      '/demo',
      undefined,
      automatic
    )
    const mcp = args.find((arg) => arg.startsWith('mcp_servers.director_session='))
    expect(mcp).toContain('enabled_tools=["orchestration"]')
    expect(mcp).toContain('tools={orchestration={approval_mode="approve"}}')
    expect(args).not.toContain('--sandbox')
    expect(args).not.toContain('--approve-for-me')
    expect(args).toContain(`approvals_reviewer="${automatic ? 'auto_review' : 'user'}"`)
    expect(args).not.toContain('--ask-for-approval')
    expect(codexThreadPermissions(automatic)).toEqual({
      approvalsReviewer: automatic ? 'auto_review' : 'user',
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write'
    })
  }
)

it('names Codex only signals it has', () => {
  const args = options({ agent: 'codex', depth: 1 } as Chat, 'demo', '/demo')
  const hooks = args.filter((a) => a.startsWith('hooks.')).map((a) => a.slice(6, a.indexOf('=')))
  expect(hooks).toHaveLength(8)
  expect(hooks).not.toContain('PostToolUseFailure')
})

it('keeps MCP and permission overrides on the saved-chat subcommand', () => {
  const args = options({ agent: 'codex', depth: 1 } as Chat, 'demo', '/demo', 'saved-chat')
  expect(args.slice(0, 2)).toEqual(['resume', 'saved-chat'])
  expect(args.findIndex((arg) => arg.startsWith('mcp_servers.director_session='))).toBeGreaterThan(
    1
  )
  expect(args.join(' ')).not.toContain('approvals_reviewer')
})

it('leaves who reviews to Codex until the person has chosen', () => {
  expect(codexThreadPermissions(undefined)).not.toHaveProperty('approvalsReviewer')
  const args = options({ agent: 'codex', depth: 1 } as Chat, 'demo', '/demo')
  expect(args.join(' ')).not.toContain('approvals_reviewer')
})

// Codex 0.160.0, as it opened in a terminal of 120 by 40.
const update = `
  ✨ Update available · 0.160.0 → 0.179.0

  Release notes: https://github.com/openai/codex/releases/latest

› 1. Update now (runs \`npm install -g @openai/codex\`)
  2. Skip
  3. Skip until next version

  enter continue · esc skip`
const hooks = `
  Hooks need review
  8 hooks are new or changed.
  Hooks can run outside the sandbox after you trust them.

› 1. Review hooks
  2. Trust all and continue
  3. Continue without trusting (hooks won't run)

  enter confirm · esc skip`
const rest = `
╭─────────────────────────────────────────────────╮
│ ✨ Update available! 0.160.0 -> 0.179.0         │
│ Run npm install -g @openai/codex to update.     │
╰─────────────────────────────────────────────────╯

› Ask Codex to do anything

  GPT-6-Astra default · ~/demo`

it('sees what Codex asks before its first prompt, and not its notice at rest', () => {
  expect(terminalDialog(update)).toBe('update')
  expect(terminalDialog(hooks)).toBe('hooks to trust')
  expect(terminalDialog(rest)).toBe('')
})

it('a helper never stands at the question for an update; the Director itself still gets it', () => {
  const node = (depth: number) => ({ agent: 'codex', model: 'gpt-6.1-sol', depth }) as Chat
  expect(options(node(2), 'x', '/demo')).toContain('check_for_update_on_startup=false')
  expect(options(node(0), 'x', '/demo')).not.toContain('check_for_update_on_startup=false')
})

it('keeps Codex working through automatic review and waits for a human permission request', () => {
  const states: string[] = []
  const guard = programScreen(
    '',
    (event) => event.screenState && states.push(event.screenState),
    () => undefined,
    () => false,
    () => undefined,
    'codex'
  )
  try {
    guard.event('AutoReview')
    guard.event('PermissionRequest')
    guard.event('AutoReview')
    expect(states).toEqual(['busy', 'waiting'])
  } finally {
    guard.close()
  }
})

it('naming the model is enough to get its program', () => {
  expect(['gpt-6-astra', 'o3', 'claude-opus-5-5', 'Sonnet', 'my-own'].map(programOf)).toEqual([
    'codex',
    'codex',
    'claude',
    'claude',
    undefined
  ])
})

describe('a Codex that says nothing until its first turn', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const ready =
    '\u001b[2J\u001b[H>_ OpenAI Codex (v0.160.0)\r\n\r\n› \r\n\r\n  GPT-6-Luna default · ~/demo'
  it('gets its task from the empty input box alone, and the Enter after the text', async () => {
    const wrote: string[] = []
    const guard = programScreen(
      'Say hello',
      () => undefined,
      (f) => wrote.push((f as { data?: string }).data ?? ''),
      () => false,
      () => undefined,
      'codex'
    )
    guard.feed(Buffer.from(ready))
    await vi.advanceTimersByTimeAsync(3100)
    expect(wrote).toEqual(['Say hello'])
    // Without its words in the box there is no Enter: on a busy computer it would only add a row.
    await vi.advanceTimersByTimeAsync(5000)
    expect(wrote).toEqual(['Say hello'])
    guard.feed(Buffer.from(ready.replace('› ', '› Say hello')))
    await vi.advanceTimersByTimeAsync(400)
    expect(wrote).toEqual(['Say hello', '\r'])
  })
  it('keeps its task while a question stands there instead', async () => {
    const wrote: object[] = []
    const asks: unknown[] = []
    const guard = programScreen(
      'Say hello',
      (e) => e.asks && asks.push(e.asks),
      (f) => wrote.push(f),
      () => false,
      () => undefined,
      'codex'
    )
    guard.feed(Buffer.from(`\u001b[2J\u001b[H${hooks.replaceAll('\n', '\r\n')}`))
    await vi.advanceTimersByTimeAsync(9000)
    expect(wrote).toEqual([])
    expect(asks).toEqual([expect.stringContaining('Press 1 to read them before you decide')])
    guard.send({ action: 'input', text: '2' })
    guard.feed(Buffer.from(ready))
    await vi.advanceTimersByTimeAsync(3200)
    guard.feed(Buffer.from(ready.replace('› ', '› Say hello')))
    await vi.advanceTimersByTimeAsync(400)
    expect(wrote).toEqual([{ data: '2' }, { data: 'Say hello' }, { data: '\r' }])
  })
  it('requires the exact helper instructions after a blank line before pressing Enter', async () => {
    const text = '確認する\n\nWhen it is finished: report back'
    const wrote: string[] = []
    const guard = programScreen(
      text,
      () => undefined,
      (f) => 'data' in f && wrote.push(String(f.data)),
      () => false,
      () => undefined,
      'codex'
    )
    const show = (line: string) => {
      const rows = line.replaceAll('\n', '\r\n  ')
      guard.feed(Buffer.from(`\u001b[?2004h${ready.replace('› ', `› ${rows}`)}`))
    }
    show('')
    await vi.advanceTimersByTimeAsync(3200)
    expect(wrote).toEqual([`\u001b[200~${text}\u001b[201~`])
    show(`${text} changed`)
    await vi.advanceTimersByTimeAsync(500)
    expect(wrote).toHaveLength(1)
    show(text)
    await vi.advanceTimersByTimeAsync(500)
    expect(wrote.slice(1)).toEqual(['\r'])
    guard.close()
  })
  it('sends a long task although the hints around the box change', async () => {
    const text = 'This demo list needs no work today.'.padEnd(60, '!')
    const wrote: string[] = []
    const guard = programScreen(
      text,
      () => undefined,
      (f) => wrote.push((f as { data?: string }).data ?? ''),
      () => false,
      () => undefined,
      'codex'
    )
    guard.feed(Buffer.from(`${ready}\r\n  ? for shortcuts`))
    await vi.advanceTimersByTimeAsync(3100)
    expect(wrote).toEqual([text])
    for (const hint of ['? for shortcuts', 'tab to queue message', '']) {
      guard.feed(Buffer.from(`${ready.replace('› ', `› ${text}`)}\r\n  ${hint}\u001b[3;63H`))
      await vi.advanceTimersByTimeAsync(100)
    }
    await vi.advanceTimersByTimeAsync(400)
    expect(wrote).toEqual([text, '\r'])
  })
})
