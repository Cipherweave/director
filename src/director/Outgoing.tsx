import { Files } from './Files'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { command, message } from './client'
import type { Chat } from './shared'

export function Outgoing({ node, terminal }: { node: Chat; terminal: () => void }) {
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  return (
    <>
      {node.outgoing && (
        <div className="user">
          {node.outgoing.from !== 'You' && <strong>{node.outgoing.from}</strong>}
          <Files files={node.outgoing.files} />
          <div>{node.outgoing.text}</div>
          <small role="status">
            {node.deferred
              ? node.line || 'Paused'
              : node.question
                ? 'Waits: the agent asks you something'
                : node.outgoing.failed
                  ? 'Typed but not sent: open Terminal'
                  : 'Sending…'}
          </small>
          {!node.deferred && !node.question && node.outgoing.failed && (
            <>
              <Button variant="ghost" size="sm" onClick={terminal}>
                Open Terminal
              </Button>
              {node.screen && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={retrying}
                  onClick={() => {
                    setRetrying(true)
                    setError('')
                    void command({ action: 'retrySubmit', id: node.id, text: node.screen })
                      .catch((e) => {
                        setError(message(e))
                      })
                      .finally(() => setRetrying(false))
                  }}
                >
                  Retry
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {error && <div role="alert">{error}</div>}
    </>
  )
}
