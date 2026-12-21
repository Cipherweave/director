import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { roleFits } from '../shared/agent-map/roles'
import { defaults, type View } from './shared'
import { command, report } from './client'

export function RoleSettings({ view }: { view: View }) {
  const [notes, set] = useState(view.roles)
  const [off, toggle] = useState(!view.roles.director && !view.roles.manager)
  const valid = roleFits(notes.director) && roleFits(notes.manager)
  function change(next: View['roles'], disabled = false) {
    set(next)
    toggle(disabled)
    if (disabled || (roleFits(next.director) && roleFits(next.manager))) {
      const roles = disabled ? { director: '', manager: '' } : next
      void command({ action: 'roles', roles }).catch(report)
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
        {(['director', 'manager'] as const).map((role) => (
          <label key={role}>
            {role === 'director' ? 'Director note' : 'Manager and helper note'}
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
            : `About ${Math.ceil(notes.director.length / 4)} and ${Math.ceil(notes.manager.length / 4)} tokens`}{' '}
          per new session
        </p>
      </section>
      {!off && !valid && <p>Use up to 200 words per role to save changes.</p>}
      <Button
        variant="outline"
        disabled={
          !off && notes.director === defaults.director && notes.manager === defaults.manager
        }
        onClick={() => change(defaults)}
      >
        Restore defaults
      </Button>
    </>
  )
}
