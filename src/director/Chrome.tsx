import { useState, type ReactNode } from 'react'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { command, send, report } from './client'
import type { View } from './shared'
import type { runs } from './runs'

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
