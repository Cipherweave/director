import { useState } from 'react'
import { Plus, FolderOpen, Ellipsis } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { command, send } from './client'
import { installation, modelLabel, type View, type Program } from './shared'
import { Models, useModels, CapacityNotice, overrideAllowed } from './Models'
import { Logo } from './Conversation'

export function Missing({ view, agent }: { view: View; agent: Program }) {
  const [copied, set] = useState(false)
  return (
    <section className="missing">
      <div className="line">
        <Logo name={agent} />
        <strong>{agent === 'claude' ? 'Claude Code' : 'OpenAI Codex'}</strong>
        <small>
          Install in{' '}
          {view.windows && !view.wsl ? 'PowerShell' : view.wsl ? 'Ubuntu' : 'your terminal'}
        </small>
      </div>
      <div className="line">
        <code>{installation(view)[agent]}</code>
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            await command({ action: 'install', agent })
            set(true)
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      Run <code>{agent}</code> to sign in. Then choose Check again.
    </section>
  )
}
export function Folder() {
  const [path, set] = useState('')
  return (
    <form
      className="line folder"
      onSubmit={(e) => {
        e.preventDefault()
        if (path.trim()) {
          send('folder', undefined, path)
        }
      }}
    >
      <Input
        value={path}
        aria-label="Folder path"
        placeholder="Paste a folder path and press Enter"
        onChange={(e) => set(e.target.value)}
      />
      <Button type="button" onClick={() => send('folder')}>
        <FolderOpen />
        Choose folder
      </Button>
    </form>
  )
}
export function Effort({ value, set }: { value: string; set: (x: string) => void }) {
  return (
    <select
      className="effort"
      aria-label="Effort"
      value={value}
      onChange={(e) => set(e.target.value)}
    >
      <option value="">Default effort</option>
      {['low', 'medium', 'high', 'xhigh', 'max'].map((x) => (
        <option key={x}>{x}</option>
      ))}
    </select>
  )
}
export function Manager({
  view,
  pick,
  reason
}: {
  view: View
  pick: (id: string) => void
  reason: string
}) {
  const director = view.board.nodes[0]
  const [name, setName] = useState('')
  const [job, setJob] = useState('')
  const [open, toggle] = useState(false)
  const [agent, choose] = useState<Program>(director.agent)
  const [more, expand] = useState(false)
  const picker = useModels(agent, open)
  const [approved, approve] = useState('')
  const other = view.available.find((a) => a !== director.agent) ?? director.agent
  const alt =
    other === director.agent
      ? director.model === 'claude-haiku-5-5'
        ? 'claude-sonnet-5-5'
        : other === 'claude'
          ? 'claude-haiku-5-5'
          : 'gpt-5.4-mini'
      : other === 'claude'
        ? 'claude-haiku-5-5'
        : 'gpt-5.4'
  const [quick, setQuick] = useState(0)
  const model = more ? picker.model : quick ? alt : director.model
  const [effort, setEffort] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const force = overrideAllowed(reason) && approved === reason
  const blocked = (!!reason && !force) || (more && (picker.loading || !!picker.error))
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
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy || blocked) {
              return
            }
            setBusy(true)
            try {
              const r = await command<{ dispatchId: string }>({
                action: 'manager',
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
              setEffort('')
              approve('')
              setName('')
              setJob('')
              fail('')
            } catch (err) {
              fail(String(err))
            } finally {
              setBusy(false)
            }
          }}
        >
          <strong>New manager</strong>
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
          <label>
            <span>What it looks after</span>
            <Textarea
              rows={3}
              placeholder="Posts and replies on X, every day"
              maxLength={240}
              value={job}
              onChange={(e) => setJob(e.target.value)}
              required
            />
          </label>
          <div className="am-models" role="group" aria-label="Manager model">
            {[director.agent, other].map((a, i) => (
              <Button
                key={i}
                size="sm"
                variant="ghost"
                type="button"
                aria-pressed={!more && quick === i}
                onClick={() => {
                  setQuick(i)
                  choose(a)
                  setEffort('')
                  expand(false)
                  fail('')
                }}
              >
                <Logo name={a} />
                {modelLabel(i ? alt : director.model)}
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
                  choose(quick ? other : director.agent)
                  setEffort('')
                }
                expand(!more)
              }}
            >
              <Ellipsis />
              More
            </Button>
          </div>
          {more && (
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
              <Effort value={effort} set={setEffort} />
            </>
          )}
          <CapacityNotice reason={reason} allow={force} approve={(v) => approve(v ? reason : '')} />
          {error && <p role="alert">{error}</p>}
          <footer className="line">
            <small>Stays until you remove it.</small>
            <Button
              title={reason || undefined}
              disabled={blocked || busy || !name.trim() || !job.trim()}
              size="sm"
            >
              Start
            </Button>
          </footer>
        </form>
      </PopoverContent>
    </Popover>
  )
}
