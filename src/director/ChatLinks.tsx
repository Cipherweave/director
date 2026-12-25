import { ChevronRight, MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { send } from './client'
import type { Chat, View } from './shared'
import { called } from '../shared/agent-map/names'
export function ChatLinks({
  waiting,
  node,
  view,
  pick
}: {
  waiting?: Chat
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
          Open {called(waiting)}
          <ChevronRight />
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
                .map(called)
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
