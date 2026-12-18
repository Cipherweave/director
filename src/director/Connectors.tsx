import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { submitCommand } from './Slash'
import { report } from './client'
import { Plug } from 'lucide-react'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import type { Chat } from './shared'

export function Connectors({ node }: { node?: Chat }) {
  return (
    <div className="connector-list">
      {node?.connectors?.length ? (
        node.connectors.map(({ name, status }) => (
          <div key={name}>
            <span>{name}</span>
            <small>{status}</small>
          </div>
        ))
      ) : (
        <p>
          {node?.interactive && !node.connectors
            ? 'Type /mcp in Terminal to see and manage connectors'
            : 'No servers reported by this session.'}
        </p>
      )}
    </div>
  )
}

export function ConnectorButton({ node, terminal }: { node: Chat; terminal: () => void }) {
  const count = node.connectors?.length ?? (node.interactive ? undefined : 0)
  const [open, setOpen] = useState(false)
  const screen = node.screen

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          className="connector-count"
          aria-label={count === undefined ? 'Connectors' : `Connectors, ${count} servers`}
          title="Connectors"
        >
          <Plug size={16} />
          {count}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="director-menu connector-popover">
        <strong>Connectors</strong>
        <Connectors node={node} />
        {node.interactive && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!screen || !node.ready}
            onClick={() => {
              if (screen) {
                setOpen(false)
                void submitCommand(screen, '/mcp', terminal).catch(report)
              }
            }}
          >
            Open /mcp in Terminal
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}
