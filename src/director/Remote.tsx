import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { command, message } from './client'
import { REACH } from './Share'
import type { View } from './shared'

/** "Connect to another computer": the link made there is pasted here. */
export function Connect({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [link, set] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog ref={dialog} className="confirm-tab share-panel" onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          command({ action: 'remoteOpen', text: link })
            .then(close)
            .catch((err) => fail(message(err)))
        }}
      >
        <strong>Connect to another computer</strong>
        <p>
          On the other computer open the “…” menu of a Director, choose “Share this Director” and
          copy the link.
        </p>
        <input
          autoFocus
          aria-label="Link"
          placeholder="director://…"
          value={link}
          onChange={(e) => {
            set(e.target.value)
            fail('')
          }}
        />
        {error && <small role="alert">{error}</small>}
        <small>{REACH}</small>
        <div className="line">
          <Button type="button" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button disabled={!link.trim()}>Connect</Button>
        </div>
      </form>
    </dialog>
  )
}
function words(remote: NonNullable<View['remote']>) {
  switch (remote.state) {
    case 'connecting':
      return `Connecting to ${remote.address}…`
    case 'waiting':
      return 'Waiting for a click on Allow at the other computer.'
    case 'lost':
      return remote.reached
        ? 'Connection lost. Reconnecting…'
        : `Could not reach ${remote.address}. Trying again…`
    case 'ended':
      return remote.reason ?? 'The connection was closed.'
    default:
      return ''
  }
}
/** Beside the tabs of a remote Director: the word that says so, and what this computer may do there. */
export function RemoteMark({ remote }: { remote: NonNullable<View['remote']> }) {
  return (
    <span className="remote-mark" title={`This Director runs on ${remote.name || remote.address}`}>
      <b className="remote-word">Remote</b>
      {remote.state === 'live' && remote.rights === 'view' && <b>View only</b>}
    </span>
  )
}
/** How long the line to the other computer takes, small, beside the settings gear. */
export function RemoteDelay({ remote }: { remote?: View['remote'] }) {
  if (remote?.state !== 'live' || remote.latency === undefined) {
    return null
  }
  return (
    <small className="remote-delay" title={`Delay of the line to ${remote.name || remote.address}`}>
      {remote.latency} ms
    </small>
  )
}
/** What a remote tab says while it is not live: over the last picture if there is one, alone if not. */
export function RemoteState({
  remote,
  bare
}: {
  remote: NonNullable<View['remote']>
  bare: boolean
}) {
  if (remote.state === 'live') {
    // A Director shared before it was started: there is nothing to show yet, and it starts over there.
    return bare ? (
      <div className="remote-state" role="status">
        <span>This Director has not started yet. Start it at the other computer.</span>
      </div>
    ) : null
  }
  return (
    <div className={bare ? 'remote-state' : 'remote-state remote-banner'} role="status">
      <span>{words(remote)}</span>
      {remote.state === 'waiting' && remote.code && (
        <small>
          Code <b>{remote.code}</b>: the other computer shows the same.
        </small>
      )}
      {remote.state === 'ended' && (
        <small>Close this tab. To connect again, ask for a new link.</small>
      )}
    </div>
  )
}
