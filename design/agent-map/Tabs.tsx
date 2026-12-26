import { useState, useEffect, useRef, type ReactNode } from 'react'
import {
  Plus,
  SquareTerminal,
  X,
  Folder,
  ChevronDown,
  Ellipsis,
  MonitorSmartphone
} from 'lucide-react'
import { ClaudeIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
export type Tab = {
  id: string
  reloading?: boolean
  folder: string
  title?: string
  terminal?: boolean
  agent?: string
  state: string
  attention?: boolean
  live?: boolean
  count?: number
  remote?: boolean
}
export const leaf = (folder: string) =>
  folder.split(/[\\/]/).findLast(Boolean) || folder || 'Choose folder'
type Actions = {
  tabs: Tab[]
  active: string
  pick: (id: string) => void
  close: (id: string) => void
  move: (a: string, b: string) => void
  create: (terminal: boolean) => void
  connect?: () => void
  menu?: (child: ReactNode) => ReactNode
}
export function Tabs({ tabs, active, pick, close, move, create, connect, menu }: Actions) {
  const [open, toggle] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const track = list.current
    if (!track) {
      return
    }
    const fit = new ResizeObserver(() => {
      const visible = Math.max(
        1,
        Math.floor((track.clientWidth + 4) / (track.clientWidth > 540 ? 200 : 148))
      )
      const width = (track.clientWidth + 4) / visible - 4
      track.style.setProperty('--tab-width', `${width}px`)
      track
        .querySelector('[aria-selected=true]')
        ?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    })
    fit.observe(track)
    return () => fit.disconnect()
  }, [])
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected=true]')
      ?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [active, tabs.length])
  return (
    <div className="workspace-tabs">
      {process.env.DIRECTOR_DEV === '1' && <strong className="dev-title">Dev</strong>}
      <div
        className="tab-track"
        role="tablist"
        ref={list}
        onWheel={(e) => {
          if (!e.deltaX) {
            e.currentTarget.scrollLeft += e.deltaY
          }
        }}
      >
        {tabs.map((t, i) => {
          const number = tabs.slice(0, i + 1).filter((x) => !!x.terminal === !!t.terminal).length
          const name = t.remote
            ? t.folder
            : t.terminal
              ? `Terminal${number > 1 ? ` ${number}` : ''}`
              : t.title
                ? `Director · ${t.title}`
                : `Director${number > 1 ? ` ${number}` : ''}`
          const title = `${name} · ${t.remote ? 'Remote: runs on another computer' : t.folder} · ${t.attention ? 'Waiting for you in Terminal' : t.reloading ? 'Reloading…' : t.state}`
          return (
            <div
              className="work-tab"
              key={t.id}
              data-active={active === t.id}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-director-tab', t.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const id = e.dataTransfer.getData('application/x-director-tab')
                if (id && id !== t.id) {
                  move(id, t.id)
                }
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  close(t.id)
                }
              }}
            >
              <button
                role="tab"
                aria-selected={active === t.id}
                title={title}
                aria-label={title}
                onClick={() => pick(t.id)}
              >
                {t.remote ? (
                  <MonitorSmartphone />
                ) : t.terminal ? (
                  <SquareTerminal />
                ) : t.agent === 'codex' ? (
                  <OpenAIIcon size={16} />
                ) : (
                  <ClaudeIcon size={16} />
                )}
                <span>{name}</span>
                {!t.terminal && <i data-state={t.state} />}
              </button>
              <button
                className="tab-close"
                aria-label={`Close ${name}`}
                onClick={() => close(t.id)}
              >
                <X />
              </button>
            </div>
          )
        })}
      </div>
      <Popover open={open} onOpenChange={toggle}>
        <PopoverTrigger asChild>
          <button title="New tab" aria-label="New tab">
            <Plus />
          </button>
        </PopoverTrigger>
        <PopoverContent collisionPadding={12} className="director-menu tab-choices" align="start">
          {[false, true].map((term) => (
            <button
              key={String(term)}
              onClick={() => {
                toggle(false)
                create(term)
              }}
            >
              {term ? 'New terminal' : 'New Director'}
            </button>
          ))}
          {connect && (
            <button
              onClick={() => {
                toggle(false)
                connect()
              }}
            >
              Connect to another computer
            </button>
          )}
        </PopoverContent>
      </Popover>
      {menu ? (
        menu(<Ellipsis />)
      ) : (
        <button aria-label="Run menu">
          <Ellipsis />
        </button>
      )}
    </div>
  )
}
export function FolderChoice({
  folder,
  recent,
  choose
}: {
  folder: string
  recent?: string[]
  choose?: (path: string) => void
}) {
  const [open, toggle] = useState(false)
  const [text, set] = useState('')
  function select(path: string) {
    toggle(false)
    set('')
    choose?.(path)
  }
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <button type="button" className="folder-choice" title={folder} aria-label="Folder">
          <Folder />
          <span>{leaf(folder)}</span>
          <ChevronDown />
        </button>
      </PopoverTrigger>
      <PopoverContent
        collisionPadding={12}
        side="top"
        className="director-menu tab-choices folders"
        align="start"
      >
        <strong>Folder</strong>
        {recent?.map((path) => (
          <button key={path} title={path} onClick={() => select(path)}>
            <span>{leaf(path)}</span>
            <small>{path}</small>
          </button>
        ))}
        <button onClick={() => select('')}>Choose a folder…</button>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim()) {
              select(text.trim())
            }
          }}
        >
          <input
            aria-label="Folder path"
            placeholder="Paste a path"
            value={text}
            onChange={(e) => set(e.target.value)}
          />
          <button>Open</button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
export function Pickers({
  folder,
  model,
  effort
}: {
  folder: ReactNode
  model: ReactNode
  effort: ReactNode
}) {
  return (
    <div className="session-pickers">
      {folder}
      {model}
      {effort}
    </div>
  )
}
