import { ArrowLeft, ChevronRight, MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { send } from './client'
import type { Chat, View } from './shared'
export function ChatLinks({
  waiting,
  parent,
  node,
  view,
  pick
}: {
  waiting?: Chat
  parent?: Chat
  node: Chat
  view: View
  pick: (id: string) => void
}) {
  const plan = view.plan
  return (
    <>
      {waiting && (
        <Button className="question" variant="outline" size="sm" onClick={() => pick(waiting.id)}>
          <MessagesSquare />
          Open {waiting.name}
          <ChevronRight />
        </Button>
      )}
      {parent && (
        <Button variant="outline" size="sm" onClick={() => pick(parent.id)}>
          <ArrowLeft />
          {parent.name}
        </Button>
      )}
      {node.pending && (
        <div>
          <p>{node.pending}</p>
          <Button onClick={() => send('answer', node.id, 'yes')}>Allow once</Button>
          <Button variant="ghost" onClick={() => send('answer', node.id, 'no')}>
            Decline
          </Button>
        </div>
      )}
      {plan?.ready && !!plan.eligible.length && (
        <SecuritySurface>
          <div>
            <p>
              Release{' '}
              {view.board.nodes
                .filter((n) => plan.eligible.includes(n.session!))
                .map((n) => n.name)
                .join(', ')}
              ? Their chats stay saved.
            </p>
            <Button onClick={() => send('approve', plan.id)}>Approve</Button>
            <Button variant="ghost" onClick={() => send('cancel')}>
              Decline
            </Button>
          </div>
        </SecuritySurface>
      )}
    </>
  )
}
