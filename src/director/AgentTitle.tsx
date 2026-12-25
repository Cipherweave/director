import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Logo } from './Messages'
import type { Chat } from './shared'
import { called } from '../shared/agent-map/names'

/** The header of a panel opened from the map: the way back to its parent, then whose chat this is. */
export function AgentTitle({
  node,
  parent,
  open
}: {
  node: Chat
  parent: Chat
  open: (id: string) => void
}) {
  return (
    <div className="agent-title">
      <Button
        variant="ghost"
        size="sm"
        className="agent-back"
        aria-label={`Back to ${called(parent)}`}
        title={`Back to ${called(parent)}`}
        onClick={() => open(parent.id)}
      >
        <ArrowLeft />
        <span>{called(parent)}</span>
      </Button>
      <Logo name={node.agent} />
      <strong title={called(node)}>{called(node)}</strong>
    </div>
  )
}
