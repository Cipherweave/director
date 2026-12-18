import { Button } from '@/components/ui/button'
import { TerminalIssue } from './Shell'
import { Motion } from './Motion'
import { SessionOptions } from './Start'
import { command, report, send } from './client'
import type { Chat, View } from './shared'
export function ProgramFooter({ view, node, chat }: { view: View; node: Chat; chat: () => void }) {
  return (
    <div className="program-footer">
      {node.mapUnavailable && <span role="status">Update Claude Code to see the map</span>}
      {!node.screen && (
        <div className="shell-rest">
          {view.launchError ? (
            <>
              <span role="status">{view.launchError}</span>
              <Button
                size="sm"
                onClick={() => void command({ action: 'warm', run: view.board.run }).catch(report)}
              >
                Retry
              </Button>
            </>
          ) : node.state === 'Starting' ? (
            <Motion>{node.agent === 'claude' ? 'Opening Claude…' : 'Opening Codex…'}</Motion>
          ) : view.blocked ? (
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
              {node.terminalIssue ? (
                <TerminalIssue issue={node.terminalIssue} />
              ) : (
                <span>{node.line}</span>
              )}
              <Button size="sm" onClick={() => send('continue', node.id)}>
                {node.conversation ? 'Continue' : 'Retry'}
              </Button>
            </>
          )}
        </div>
      )}
      <div className="program-options">
        {!node.parent && <SessionOptions node={node} view={view} />}

        {view.paused && node.screen && (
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
