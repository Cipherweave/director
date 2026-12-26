import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { codexReviews } from './codex-review'
import type { Chat } from './shared'

it('uses the newest completed context for the exact turn even after a large tool result', async () => {
  const home = await mkdtemp(join(tmpdir(), 'director-review-'))
  vi.stubEnv('DIRECTOR_MAP_TERMINAL_CODEX_HOME', home)
  vi.stubEnv('CODEX_HOME', home)
  const session = 'd0707b94-7545-4f23-94d3-81cf3a1e22a6'
  const path = join(home, 'sessions', `rollout-fixture-${session}.jsonl`)
  const context = (id: string, reviewer: string) =>
    JSON.stringify({ type: 'turn_context', payload: { turn_id: id, approvals_reviewer: reviewer } })
  const latest = 'current-turn'
  const hook = {
    session_id: session,
    transcript_path: path,
    hook_event_name: 'PermissionRequest',
    turn_id: latest
  }
  const reviews = codexReviews({ agent: 'codex' } as Chat, home)
  try {
    await mkdir(join(home, 'sessions'))
    await writeFile(
      path,
      [
        context(latest, 'auto_review'),
        JSON.stringify({ type: 'tool_result', text: 'ø'.repeat(180_000) }),
        context('different-turn', 'user'),
        ''
      ].join('\n')
    )
    expect(await reviews(hook)).toBe(true)
    expect(await reviews({ ...hook, turn_id: 'missing-turn' })).toBe(false)
    await appendFile(path, context(latest, 'user'))
    expect(await reviews(hook)).toBe(true)
    await appendFile(path, '\n')
    expect(await reviews(hook)).toBe(false)
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
