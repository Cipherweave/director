import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { useNewTabAgentMenuRows } from '@/components/agent/launch-menu/use-new-tab-agent-menu-rows'
import { useAgentDetectionTargetForWorktree } from '@/lib/agent-session/launch/inventory/useAgentDetectionTarget'
import type { AgentPickerDraft } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

import { defaultRoles, roleFits } from '../../../../shared/agent-map/roles'

function readRoles() {
  return {
    director: localStorage.getItem('agentMap.director') ?? defaultRoles.director,
    manager: localStorage.getItem('agentMap.manager') ?? defaultRoles.manager
  }
}

export default function Director({
  workspace,
  start,
  busy
}: {
  workspace: string
  start: (
    agent: TuiAgent,
    model: string | undefined,
    goal: string,
    roles: typeof defaultRoles
  ) => void
  busy: boolean
}) {
  const [roles, setRoles] = useState(readRoles)
  const valid = Object.values(roles).every(roleFits)
  function edit(role: keyof typeof roles, value: string) {
    setRoles((prev) => ({ ...prev, [role]: value }))
    if (roleFits(value)) {
      localStorage.setItem(`agentMap.${role}`, value)
    }
  }
  const [goal, setGoal] = useState('')
  const [settings, expand] = useState(false)
  const [choice, choose] = useState<{ agent: TuiAgent; draft?: AgentPickerDraft } | undefined>(
    () => {
      try {
        return JSON.parse(localStorage.getItem('agentMap.choice') ?? 'null') ?? undefined
      } catch {
        return undefined
      }
    }
  )
  const detection = useAgentDetectionTargetForWorktree(workspace)
  const model = useNewTabAgentMenuRows(workspace, true, detection)
  return (
    <form
      className="m-auto flex min-h-0 w-full overflow-y-auto max-w-sm flex-col gap-3 p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        if (choice && goal.trim() && valid && !busy) {
          localStorage.setItem(
            'agentMap.choice',
            JSON.stringify({
              agent: choice.agent,
              draft: choice.draft && {
                agent: choice.agent,
                surface: choice.draft.surface,
                choices: { model: choice.draft.choices.model }
              }
            })
          )
          start(choice.agent, choice.draft?.choices.model ?? undefined, goal.trim(), roles)
        }
      }}
    >
      <div className="flex items-center justify-between">
        <strong>Start a Director</strong>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={settings}
          onClick={() => expand(!settings)}
        >
          Roles
        </Button>
      </div>
      <Textarea
        className="min-h-36 resize-y"
        aria-label="Goal"
        placeholder="What should we work on?"
        disabled={busy}
        value={goal}
        onChange={(e) => setGoal(e.target.value)}
        maxLength={8000}
        required
      />
      <AgentLaunchPicker
        model={model}
        worktreeId={workspace}
        value={choice?.draft}
        agent={choice?.agent ?? null}
        emptyLabel="Choose model"
        disabled={busy}
        onPick={(agent, draft) => choose({ agent, draft })}
      />
      {settings && (
        <div>
          <p className="mt-2 text-xs text-muted-foreground">
            Saved for new runs. Clear a field to add no instructions. Workers receive just their
            task.
          </p>
          {(['director', 'manager'] as const).map((role) => (
            <label key={role} className="mt-3 block">
              {role === 'director' ? 'Director' : 'Manager'}
              <Textarea
                className="mt-1 min-h-28"
                disabled={busy}
                value={roles[role]}
                onChange={(e) => edit(role, e.target.value)}
                aria-invalid={!roleFits(roles[role])}
              />
            </label>
          ))}
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              edit('director', defaultRoles.director)
              edit('manager', defaultRoles.manager)
            }}
          >
            Restore defaults
          </Button>
        </div>
      )}
      {!valid && <p role="alert">Use up to 120 words and 4,000 characters per role.</p>}
      <Button disabled={busy || !choice || !goal.trim() || !valid} type="submit">
        {busy ? 'Starting…' : 'Start'}
      </Button>
    </form>
  )
}
