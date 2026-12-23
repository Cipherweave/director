import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { roleFits } from '../shared/agent-map/roles'
import { defaults, type View } from './shared'
import { command, report } from './client'

const roles = ['director', 'manager', 'helper'] as const

export function RoleSettings({ view }: { view: View }) {
  const [notes, set] = useState({ ...view.roles, helper: view.roles.helper ?? view.roles.manager })
  const [off, toggle] = useState(!Object.values(view.roles).some(Boolean))
  const valid = Object.values(notes).every(roleFits)
  function change(next: typeof notes, disabled = false) {
    set(next)
    toggle(disabled)
    if (disabled || Object.values(next).every(roleFits)) {
      const saved = disabled ? { director: '', manager: '', helper: '' } : next
      void command({ action: 'roles', roles: saved }).catch(report)
    }
  }
  return (
    <>
      <section>
        <label className="line">
          Add nothing
          <Switch
            aria-label="Add nothing"
            checked={off}
            onCheckedChange={(v) => change(notes, v)}
          />
        </label>
        {roles.map((role) => (
          <label key={role}>
            {{ director: 'Director note', manager: 'Manager note', helper: 'Helper note' }[role]}
            <Textarea
              disabled={off}
              value={notes[role]}
              onChange={(e) =>
                change({
                  ...notes,
                  [role]: e.target.value
                })
              }
            />
          </label>
        ))}
        <p>
          {off
            ? '0 tokens'
            : `About ${Math.ceil(notes.director.length / 4)}, ${Math.ceil(notes.manager.length / 4)} and ${Math.ceil(notes.helper.length / 4)} tokens`}{' '}
          per new session
        </p>
      </section>
      {!off && !valid && <p>Use up to 200 words per role to save changes.</p>}
      <Button
        variant="outline"
        disabled={!off && roles.every((role) => notes[role] === defaults[role])}
        onClick={() => change(defaults)}
      >
        Restore defaults
      </Button>
    </>
  )
}
