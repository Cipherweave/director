// What stands under a chat that does not work: its state, why it could not open, and the way on.
import { CircleCheck, CircleHelp, CirclePause } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Motion } from './Motion'
import { statusText } from './connectors-data'
import { stepWords } from '../shared/agent-map/layers'
import type { Chat } from './shared'

export function Condition({
  node,
  quiet,
  opening,
  open
}: {
  node: Chat
  quiet: boolean
  opening: boolean
  open: () => void
}) {
  const Status = node.question
    ? CircleHelp
    : ['Paused', 'Stopped', 'Failed'].includes(node.state)
      ? CirclePause
      : CircleCheck
  return (
    <>
      {!quiet && !node.coming && (
        <>
          <span className={`status ${node.state.split(' ')[0]}`}>
            <Status />
            {node.interactive && node.question ? node.line : (stepWords(node)?.state ?? node.state)}
          </span>
          {node.reloadError ? (
            <span className="reload-error" role="alert" title={node.reloadError}>
              {node.reloadError}
            </span>
          ) : (
            node.state !== 'Idle' &&
            !(node.interactive && node.question) && <span>{statusText(node)}</span>
          )}
        </>
      )}
      {node.coming && (
        <Motion>{node.line && node.coming !== 'opens' ? node.line : 'Opening'}</Motion>
      )}
      {node.state === 'Paused' && (
        <Button size="sm" variant="outline" disabled={opening} onClick={open}>
          {opening ? <Motion>Opening</Motion> : node.line ? 'Try again' : 'Continue'}
        </Button>
      )}
    </>
  )
}
