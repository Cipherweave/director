import { missingReading } from './shared'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Models, useModels, CapacityNotice, overrideAllowed } from './Models'
import { roleFits } from '../shared/agent-map/roles'
import { defaults, type Program, type View } from './shared'
import { Logo } from './Conversation'
import { Effort } from './Controls'
import { Motion } from './Motion'
import { message, command } from './client'

export function Start({
  view,
  submit,
  reason
}: {
  view: View
  submit: () => void
  reason: string
}) {
  const [goal, edit] = useState('')
  const [agent, pick] = useState<Program>(
    view.available.find((x) => x === localStorage.getItem('provider')) ?? view.available[0]
  )
  const picker = useModels(agent)
  const [approved, approve] = useState('')
  const force = overrideAllowed(reason) && approved === reason
  const blocked =
    (!!reason && reason !== missingReading && !force) || !!picker.error || picker.loading
  const [effort, setEffort] = useState(localStorage.getItem('effort') ?? '')
  const [roles, change] = useState(view.roles)
  const [open, expand] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const valid = Object.values(roles).every(roleFits)
  return (
    <form
      onChange={() => fail('')}
      onClick={() => fail('')}
      className="start"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!agent || !valid || busy || blocked) {
          return
        }
        wait(true)
        try {
          await command({ action: 'roles', roles })
          await command({ action: 'start', agent, text: goal, model: picker.model, effort, force })
          localStorage.setItem('effort', effort)
          localStorage.setItem('provider', agent)
          submit()
        } catch (err) {
          fail(message(err))
        } finally {
          wait(false)
        }
      }}
    >
      <div className="line">
        <strong>Start a Director</strong>
        <Button variant="ghost" type="button" size="sm" onClick={() => expand(!open)}>
          Roles
        </Button>
      </div>
      <Textarea
        aria-label="Goal"
        placeholder="What should we work on?"
        value={goal}
        onChange={(e) => edit(e.target.value)}
        required
        maxLength={8000}
      />
      <div className="line">
        {view.available.map((a) => (
          <Button
            type="button"
            key={a}
            variant={a === agent ? 'outline' : 'ghost'}
            aria-pressed={a === agent}
            onClick={() => {
              pick(a)
            }}
          >
            <Logo name={a} />
            {a === 'claude' ? 'Claude' : 'Codex'}
          </Button>
        ))}
        <Models picker={picker} />
      </div>
      <Effort value={effort} set={setEffort} />
      {open && (
        <>
          {(['director', 'manager'] as const).map((k) => (
            <label key={k}>
              {k === 'director' ? 'Director' : 'Manager'}
              <Textarea
                value={roles[k]}
                onChange={(e) => change({ ...roles, [k]: e.target.value })}
              />
            </label>
          ))}
          <Button variant="ghost" type="button" onClick={() => change(defaults)}>
            Restore roles
          </Button>
        </>
      )}
      {!valid && <p>Use up to 120 words per role.</p>}
      {error && <p role="alert">{error}</p>}
      <CapacityNotice reason={reason} allow={force} approve={(v) => approve(v ? reason : '')} />
      <Button
        type="submit"
        title={reason || undefined}
        disabled={!goal.trim() || !valid || busy || !agent || blocked}
      >
        {busy ? <Motion>Starting Director</Motion> : 'Start'}
      </Button>
    </form>
  )
}
