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
        <p>No servers reported by this session.</p>
      )}
    </div>
  )
}

export function ConnectorButton({ node }: { node: Chat }) {
  const count = node.connectors?.length ?? 0

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className="connector-count"
          aria-label={`Connectors, ${count} servers`}
          title="Connectors"
        >
          <Plug size={16} />
          {count}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className="director-menu connector-popover">
        <strong>Connectors</strong>
        <Connectors node={node} />
      </PopoverContent>
    </Popover>
  )
}
