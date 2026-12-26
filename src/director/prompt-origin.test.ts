import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Origin from './prompt-origin'
import type { Event } from './provider'
import type { Chat } from './shared'

let promptOrigin: typeof Origin.promptOrigin
beforeAll(async () => {
  process.env.DIRECTOR_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ promptOrigin } = await import('./prompt-origin'))
})
const sid = '0f0f0f0f-0000-4000-8000-000000000000'
const CROSS =
  '<cross-session-message from-name="Site">\nThe page is ready.\n</cross-session-message>'
const line = (text: string, extra: object) =>
  `${JSON.stringify({ sessionId: sid, type: 'user', timestamp: new Date().toISOString(), message: { content: text }, ...extra })}\n`
const peer = line(`Another Claude session sent a message:\n${CROSS}`, {
  isMeta: true,
  origin: { kind: 'peer' }
})
const typed = (text: string) => line(text, { origin: { kind: 'human' }, promptSource: 'typed' })

describe('a prompt that just went in', () => {
  let file: string, node: Chat, seen: Event[], asked: ReturnType<typeof Origin.promptOrigin>
  const hear = (prompt: string) =>
    asked.heard({
      hook_event_name: 'UserPromptSubmit',
      session_id: sid,
      transcript_path: file,
      prompt
    })
  const decided = () => vi.waitFor(() => expect(seen).toHaveLength(1))
  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'origin-'))
    const projects = join(dir, '.claude', 'projects', 'demo')
    mkdirSync(projects, { recursive: true })
    file = join(projects, `${sid}.jsonl`)
    writeFileSync(file, '')
    vi.stubEnv('DIRECTOR_MAP_TERMINAL_CLAUDE_CONFIG_DIR', join(dir, '.claude'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, '.claude'))
    node = { agent: 'claude' } as Chat
    seen = []
    asked = promptOrigin(
      node,
      dir,
      (e) => seen.push(e),
      () => false
    )
  })
  afterEach(() => {
    asked.forget()
    vi.unstubAllEnvs()
  })
  it('from another agent never becomes a message', async () => {
    await hear(CROSS)
    expect(seen).toEqual([])
    appendFileSync(file, peer)
    await decided()
    expect(seen).toEqual([{ woken: true }])
  })
  it('from another agent is remembered as words it was spoken to with', async () => {
    await hear('Go on')
    expect(node.addressed).toBeUndefined()
    await hear(CROSS)
    expect(node.addressed).toBe(true)
  })
  it('typed in Terminal shows, also the very words of such a message', async () => {
    await hear(CROSS)
    appendFileSync(file, typed(CROSS))
    await decided()
    expect(seen).toEqual([{ user: CROSS, own: true }])
  })
  it('does not take the one he is sending for it', async () => {
    node.outgoing = { text: 'Fix the menu', from: 'You' }
    await hear(CROSS)
    appendFileSync(file, peer)
    await decided()
    expect(seen).toEqual([{ woken: true }])
    seen.length = 0
    await hear('Fix the menu')
    expect(seen).toEqual([{ user: 'Fix the menu' }])
  })
  it('is decided before the first step shows, and by its words when no row ever came', async () => {
    await hear(CROSS)
    await asked.settle()
    expect(seen).toEqual([{ woken: true }])
    await hear('Fix the menu')
    await asked.settle()
    expect(seen[1]).toEqual({ user: 'Fix the menu', own: true })
  })
  it('matches canonically equivalent prompts without dropping combining marks', async () => {
    node.outgoing = { text: 'Cafe\u0301', from: 'You' }
    await hear('Café')
    expect(seen).toEqual([{ user: 'Café' }])
  })
  it('is not answered by the same words asked earlier', async () => {
    const old = JSON.parse(typed(CROSS))
    old.timestamp = new Date(Date.now() - 60000).toISOString()
    appendFileSync(file, `${JSON.stringify(old)}\n`)
    await hear(CROSS)
    appendFileSync(file, peer)
    await decided()
    expect(seen).toEqual([{ woken: true }])
  })
})
