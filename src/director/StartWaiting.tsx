import { command, report } from './client'
import { waitingText } from '../shared/agent-map/keeper'
import type { Chat, View } from './shared'

export function StartWaiting({ node, view }: { node: Chat; view: View }) {
  if (node.keeper?.state !== 'waiting') return null
  return (
    <div className="capacity-warning" role="status">
      {waitingText(node.keeper)}
      {!view.remote && node.manualStart && view.selected === node.id && (
        <button
          onClick={() =>
            void command({ action: 'startAnyway', id: node.id, run: view.board.run }).catch(report)
          }
        >
          Start anyway
        </button>
      )}
    </div>
  )
}
