import { Button } from '@/components/ui/button'
import { SessionOptions } from './Start'
import { command, report, send } from './client'
import type { Chat, View } from './shared'
export function ProgramFooter({ view, node, chat }: { view: View; node: Chat; chat: () => void }) {
  return (
    <div className="program-footer">
      {!node.screen && (
        <div className="shell-rest">
          {view.blocked ? (
            <div className="capacity-warning">
              {view.blocked}
              <button
                onClick={() =>
                  void command({ action: 'warm', run: view.board.run, force: true }).catch(report)
                }
              >
                Start anyway
              </button>
            </div>
          ) : (
            <>
              <span>{node.line}</span>
              <Button size="sm" onClick={() => send('continue', node.id)}>
                Continue
              </Button>
            </>
          )}
        </div>
      )}
      <div className="program-options">
        {!node.parent && <SessionOptions node={node} view={view} />}
        {node.screen && !node.ready && <small>{node.line}</small>}
        {view.paused && (
          <Button size="sm" variant="outline" onClick={() => send('continueAll')}>
            Continue all
          </Button>
        )}
        {view.plan?.ready && (
          <Button size="sm" onClick={chat}>
            Review in Chat
          </Button>
        )}
      </div>
    </div>
  )
}
