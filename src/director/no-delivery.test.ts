// The checklist context and manager completion are the only exceptions to the rule since 1.4.8. No other code of
// ours may reach into how Claude or Codex runs, talks or wakes. (The help names `codex queue`, for the
// agents: the app itself never runs it.)
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const sources = (folder: string, ends: string) =>
  readdirSync(join(__dirname, folder))
    .filter((f) => f.endsWith(ends) && !/[._]test\.|fixture/.test(f))
    .map((f) => [f, readFileSync(join(__dirname, folder, f), 'utf8')])

it('limits hook replies and automatic wakes to checklist context and manager completion', () => {
  const words =
    /additionalContext|hookSpecificOutput|permissionDecision|"decision": "block"|wakeManagers|asyncRewake|--plugin-dir|MESSAGING_SOCKET|\[\s*["']queue["']/
  const all = [...sources('.', '.ts'), ...sources('../../config/agent-map/host', '.go')]
  expect(all.length).toBeGreaterThan(200)
  const checklistReply =
    'output := map[string]any{"hookSpecificOutput": map[string]string{"hookEventName": event, "additionalContext": reply.Result}}'
  expect(all.filter(([file]) => file === 'checklist_context.go')[0][1]).toContain(checklistReply)
  const stopReply = 'Encode(map[string]string{"decision": "block", "reason": reply.Result})'
  expect(all.find(([file]) => file === 'checklist_context.go')?.[1]).toContain(stopReply)
  expect(
    all
      .filter(([file, text]) =>
        words.test(
          file === 'checklist_context.go'
            ? text.replace(checklistReply, '').replace(stopReply, '')
            : file === 'manager-finish.ts'
              ? text.replace('export function wakeManagers(', '')
              : file === 'sessions.ts'
                ? text
                    .replace('finishActivity, mayWake, wakeManagers', 'finishActivity, mayWake')
                    .replace(/wakeManagers\(\s*view\.board,/, '')
                : text
        )
      )
      .map(([file]) => file)
  ).toEqual([])
})
