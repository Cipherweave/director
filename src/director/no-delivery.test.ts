// The rule since 1.4.8: Director shows the team and delivers nothing. No code of
// ours may reach into how Claude or Codex runs, talks or wakes. (The help names `codex queue`, for the
// agents: the app itself never runs it.)
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const sources = (folder: string, ends: string) =>
  readdirSync(join(__dirname, folder))
    .filter((f) => f.endsWith(ends) && !/[._]test\.|fixture/.test(f))
    .map((f) => [f, readFileSync(join(__dirname, folder, f), 'utf8')])

it('no hook answers, wakes or blocks, and no program is given a mod or an inbox of ours', () => {
  const words =
    /additionalContext|hookSpecificOutput|permissionDecision|asyncRewake|--plugin-dir|MESSAGING_SOCKET|\[\s*["']queue["']/
  const all = [...sources('.', '.ts'), ...sources('../../config/agent-map/host', '.go')]
  expect(all.length).toBeGreaterThan(200)
  expect(all.filter(([, text]) => words.test(text)).map(([f]) => f)).toEqual([])
})
