import { useState, useEffect, type ReactNode } from 'react'
import { Minus, Square, Copy, X } from 'lucide-react'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { command, bridge, send, report } from './client'
import type { View } from './shared'
import type { runs } from './runs'

export function Caption() {
  const [max, set] = useState(false)
  useEffect(() => {
    void command<boolean>({ action: 'window' }).then(set).catch(report)
    return bridge.maximized(set)
  }, [])
  return (
    <div className="caption">
      {(['minimize', 'maximize', 'close'] as const).map((action, i) => {
        const Icon = [Minus, max ? Copy : Square, X][i]
        const label = ['Minimize', max ? 'Restore' : 'Maximize', 'Close'][i]
        return (
          <button
            key={action}
            title={label}
            aria-label={label}
            onClick={() => send('window', undefined, action)}
          >
            <Icon />
          </button>
        )
      })}
    </div>
  )
}
export function Menu({
  view,
  about,
  children
}: {
  view: View
  about: () => void
  children: ReactNode
}) {
  const [open, toggle] = useState(false)
  const [history, set] = useState<ReturnType<typeof runs>>([])
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        toggle(v)
        if (v) {
          void command<ReturnType<typeof runs>>({ action: 'runs' }).then(set).catch(report)
        }
      }}
    >
      <PopoverTrigger asChild>
        <button className="tab" aria-label="Run menu">
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="runs" onClick={() => toggle(false)}>
        <small>{view.folder}</small>
        {!view.board.nodes.length && (
          <>
            <Button size="sm" variant="ghost" onClick={() => send('folder')}>
              Choose folder
            </Button>
            <Button variant="ghost" size="sm" onClick={() => send('connect')}>
              Connect
            </Button>
          </>
        )}
        {!!view.board.nodes.length && (
          <Button variant="ghost" size="sm" onClick={() => send('new')}>
            New run
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => send('theme', undefined, 'system')}>
          Use system theme
        </Button>
        <Button variant="ghost" size="sm" onClick={about}>
          About Director
        </Button>
        {history.length > 0 && <strong>Past runs</strong>}
        {history.map((row) => (
          <button key={row.id} onClick={() => send('openRun', undefined, row.id)}>
            {row.name}
            <small>
              {new Date(row.date).toLocaleDateString()} · {row.count} agents
              {row.legacy ? ' · Choose original folder' : ''}
            </small>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  )
}
