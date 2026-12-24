import { useState } from 'react'
import { Ellipsis, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { command, message } from './client'
import { modelLabel, missingReading, type View, type Program } from './shared'
import { Models, useModels, CapacityNotice, overrideAllowed } from './Models'
import { Logo } from './Conversation'
import { Effort } from './Controls'
import { Motion } from './Motion'
import { useUnsent } from './unsent'

export function Manager({
  view,
  pick,
  reason
}: {
  view: View
  pick: (id: string) => void
  reason: string
}) {
  const preset = view.settings?.manager
  const root = view.board.nodes[0]
  const director =
    preset?.agent && view.available.includes(preset.agent)
      ? { ...root, agent: preset.agent, model: preset.model ?? '' }
      : root
  const { unsent, keep } = useUnsent()
  const mine = (field: string) => `${field} of a new manager, ${view.board.run}`
  const [name, job] = [unsent(mine('Name')), unsent(mine('Job'))]
  const setName = (text: string) => keep(mine('Name'), text)
  const setJob = (text: string) => keep(mine('Job'), text)
  // The second way: an existing chat, by its session id.
  const [existing, setExisting] = useState(false)
  const [session, setSession] = useState('')
  const [open, toggle] = useState(false)
  const [agent, choose] = useState<Program>(director.agent)
  const [more, expand] = useState(false)
  const picker = useModels(agent, open)
  const [approved, approve] = useState('')
  const other =
    view.available.find((a) => a !== director.agent) ??
    (director.model ? director.agent : undefined)
  const shortcuts = other ? [director.agent, other] : [director.agent]
  const [quick, setQuick] = useState(0)
  const model = more ? picker.model : quick ? '' : director.model
  const [effort, setEffort] = useState(preset?.effort ?? '')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const force = !!view.settings?.force || (overrideAllowed(reason) && approved === reason)
  const blocked =
    (!!reason && reason !== missingReading && !force) ||
    (more && (picker.loading || !!picker.error))
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        toggle(v)
        approve('')
        fail('')
      }}
    >
      <PopoverTrigger asChild>
        <Button
          size="sm"
          className="am-add"
          title={reason || 'Add Manager'}
          aria-description={reason || undefined}
          variant="ghost"
          aria-label="Add Manager"
        >
          <Plus />
          <span>Manager</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        collisionPadding={12}
        className="am-detail am-new-manager shadow-floating"
      >
        <form
          onChange={() => fail('')}
          onClick={() => fail('')}
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy || blocked) {
              return
            }
            setBusy(true)
            try {
              if (existing) {
                await command({
                  action: 'attachChat',
                  run: view.board.run,
                  name: name.trim(),
                  text: session.trim(),
                  force
                })
                toggle(false)
                setExisting(false)
                setName('')
                setSession('')
                return
              }
              const r = await command<{ dispatchId: string }>({
                action: 'manager',
                run: view.board.run,
                name: name.trim(),
                text: job.trim(),
                agent,
                model,
                effort,
                force
              })
              pick(r.dispatchId)
              toggle(false)
              expand(false)
              setQuick(0)
              choose(director.agent)
              setEffort(preset?.effort ?? '')
              approve('')
              setName('')
              setJob('')
              fail('')
            } catch (err) {
              fail(message(err))
            } finally {
              setBusy(false)
            }
          }}
        >
          <strong>{existing ? 'Existing chat as a manager' : 'New manager'}</strong>
          <label>
            <span>Name</span>
            <Input
              placeholder="Marketing"
              maxLength={24}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          {existing && (
            <label>
              <span>Session ID</span>
              <Input
                placeholder="From the same folder, like Continue Claude"
                value={session}
                onChange={(e) => setSession(e.target.value)}
                spellCheck={false}
                required
              />
            </label>
          )}
          <label hidden={existing}>
            <span>What it looks after</span>
            <Textarea
              rows={3}
              placeholder="Posts and replies on X, every day"
              maxLength={240}
              value={job}
              onChange={(e) => setJob(e.target.value)}
              required={!existing}
            />
          </label>
          <div className="am-models" role="group" aria-label="Manager model" hidden={existing}>
            {shortcuts.map((a, i) => (
              <Button
                key={i}
                size="sm"
                variant="ghost"
                type="button"
                aria-pressed={!more && quick === i}
                onClick={() => {
                  setQuick(i)
                  choose(a)
                  setEffort(preset?.effort ?? '')
                  expand(false)
                  fail('')
                }}
              >
                <Logo name={a} />
                {i ? `${a === 'claude' ? 'Claude' : 'Codex'} default` : modelLabel(director.model)}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-pressed={more}
              aria-label="More models"
              onClick={() => {
                if (more) {
                  choose((quick && other) || director.agent)
                  setEffort(preset?.effort ?? '')
                }
                expand(!more)
              }}
            >
              <Ellipsis />
              More
            </Button>
          </div>
          {more && !existing && (
            <>
              <div className="line">
                {view.available.map((a) => (
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    key={a}
                    aria-pressed={a === agent}
                    onClick={() => choose(a)}
                  >
                    <Logo name={a} />
                    {a === 'claude' ? 'Claude' : 'Codex'}
                  </Button>
                ))}
              </div>
              <Models picker={picker} />
              <Effort model={model} agent={agent} value={effort} set={setEffort} />
            </>
          )}
          <CapacityNotice reason={reason} allow={force} approve={(v) => approve(v ? reason : '')} />
          {error && <p role="alert">{error}</p>}
          <footer className="line">
            <button type="button" className="am-existing" onClick={() => setExisting(!existing)}>
              {existing ? 'Start a new one' : 'Use an existing chat'}
            </button>
            <Button
              title={reason || undefined}
              disabled={blocked || busy || !name.trim() || !(existing ? session : job).trim()}
              size="sm"
            >
              {busy ? <Motion>Starting Manager</Motion> : existing ? 'Attach' : 'Start'}
            </Button>
          </footer>
          <small className="am-stays">
            {existing ? 'Its history stays. Nothing is sent to it.' : 'Stays until you remove it.'}
          </small>
        </form>
      </PopoverContent>
    </Popover>
  )
}
