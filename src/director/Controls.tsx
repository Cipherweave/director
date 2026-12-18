import { useState } from 'react'
import { Plus, FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { command, send } from './client'
import { installCommands, modelLabel, type View, type Program } from './shared'
import { Logo } from './Conversation'

export function Missing({ view }: { view: View }) {
  const [copied, set] = useState('')
  return (['claude', 'codex'] as const)
    .filter((a) => !view.available.includes(a))
    .map((agent) => (
      <section className="missing" key={agent}>
        <div>Install {agent === 'claude' ? 'Claude Code' : 'Codex'} in your Ubuntu terminal.</div>
        <div className="line">
          <code>{installCommands[agent]}</code>
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              await command({ action: 'install', agent })
              set(agent)
            }}
          >
            {copied === agent ? 'Copied' : 'Copy'}
          </Button>
        </div>
        Run <code>{agent}</code> to sign in. Reopen Director from that terminal.
      </section>
    ))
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
export function Manager({ view, pick }: { view: View; pick: (id: string) => void }) {
  const director = view.board.nodes[0]
  const [name, setName] = useState('')
  const [job, setJob] = useState('')
  const [open, toggle] = useState(false)
  const [agent, choose] = useState<Program>(director.agent)
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const inherited = agent === director.agent
  const force = error.includes('Capacity exceeded')
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        toggle(v)
        fail('')
      }}
    >
      <PopoverTrigger asChild>
        <Button size="sm" className="am-add" variant="ghost" aria-label="Add Manager">
          <Plus />
          <span>Manager</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="bottom"
        collisionPadding={12}
        className="am-detail am-new-manager"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            if (busy) {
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
            Name
            <Input
              placeholder="Marketing"
              maxLength={24}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </label>
          <label>
            What it looks after
            <Textarea
              placeholder="Posts and replies, every day"
              maxLength={240}
              value={job}
              onChange={(e) => setJob(e.target.value)}
              required
            />
          </label>
          <div className="line">
            {view.available.map((a) => (
              <Button
                key={a}
                type="button"
                size="sm"
                aria-pressed={agent === a}
                variant={agent === a ? 'outline' : 'ghost'}
                onClick={() => {
                  choose(a)
                  setModel('')
                  setEffort('')
                }}
              >
                <Logo name={a} />
                {a === director.agent && director.model
                  ? modelLabel(director.model)
                  : a === 'claude'
                    ? 'Claude'
                    : 'Codex'}
              </Button>
            ))}
          </div>
          <div className="line">
            <Input
              aria-label="Manager model"
              placeholder={inherited ? modelLabel(director.model) : 'Model ID'}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <Effort value={effort} set={setEffort} />
          </div>
          {error && <p role="alert">{error}</p>}
          <footer className="line">
            <small>Stays until you remove it.</small>
            <Button disabled={busy || !name.trim() || !job.trim()} size="sm">
              {force ? 'Start anyway' : 'Start'}
            </Button>
          </footer>
        </form>
      </PopoverContent>
    </Popover>
  )
}
