import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { command, message } from './client'
import type { View } from './shared'

/** "Connect to another computer": the link made there is pasted here. */
export function Connect({
  close,
  computers = []
}: {
  close: () => void
  computers?: View['computers']
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [link, set] = useState('')
  const [error, fail] = useState('')
  // Forget asks once more: getting back takes a new link.
  const [forgetting, forget] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  const run = (action: string, more: object, done?: () => void) =>
    void command({ action, ...more })
      .then(done)
      .catch((err) => fail(message(err)))
  return (
    <dialog ref={dialog} className="confirm-tab share-panel" onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          run('remoteOpen', { text: link }, close)
        }}
      >
        <strong>Connect to another computer</strong>
        {computers.length > 0 && (
          <>
            <strong className="share-head">Your computers</strong>
            {computers.map((c) => (
              <span className="share-device" key={c.id}>
                <span>{c.name || c.address}</span>
                <small>{c.address}</small>
                <Button type="button" onClick={() => run('remoteComputer', { id: c.id }, close)}>
                  Open
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    forgetting === c.id ? run('remoteForget', { id: c.id }) : forget(c.id)
                  }
                >
                  {forgetting === c.id ? 'Yes, forget it' : 'Forget'}
                </Button>
              </span>
            ))}
            <strong className="share-head">A new link</strong>
          </>
        )}
        <p>
          On the other computer open the “…” menu of a Director, choose “Share this Director” and
          copy the link.
        </p>
        <input
          autoFocus={!computers.length}
          aria-label="Link"
          placeholder="director://…"
          value={link}
          onChange={(e) => {
            set(e.target.value)
            fail('')
          }}
        />
        {error && <small role="alert">{error}</small>}
        <small>
          A link through a relay works from any network. A direct link works only on the same
          network or a VPN such as Tailscale or WireGuard.
        </small>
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
      return 'Waiting for someone to let you in at the other computer.'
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
/** Seconds until `at`, counted down on screen. */
function useLeft(at?: number) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    tick(Date.now())
    if (!at) {
      return
    }
    const timer = setInterval(() => tick(Date.now()), 500)
    return () => clearInterval(timer)
  }, [at])
  return at ? Math.max(0, Math.ceil((at - now) / 1000)) : 0
}
/**
 * The password of the other computer. It is kept in the field alone, never in the page's state,
 * and the field is emptied as soon as it is sent.
 */
function Password({ remote, id }: { remote: NonNullable<View['remote']>; id: string }) {
  const field = useRef<HTMLInputElement>(null)
  const [error, fail] = useState('')
  const left = useLeft(remote.waitUntil)
  const held = left > 0 || !!remote.checking
  useEffect(() => {
    if (!held) {
      field.current?.focus()
    }
  }, [held])
  const note =
    error ||
    (left > 0
      ? `Too many wrong tries. You can try again in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}.`
      : remote.wrong
        ? 'That password is not right.'
        : remote.reason)
  return (
    <form
      className="remote-password"
      onSubmit={(e) => {
        e.preventDefault()
        const input = field.current!
        const bytes = new TextEncoder().encode(input.value)
        input.value = ''
        if (bytes.length) {
          fail('')
          void command({ action: 'remotePassword', id, bytes })
            .catch((err) => fail(message(err)))
            .finally(() => bytes.fill(0))
        }
      }}
    >
      <label>
        Password of {remote.name || 'the other computer'}
        <input
          ref={field}
          type="password"
          autoComplete="off"
          spellCheck={false}
          maxLength={256}
          disabled={held}
        />
      </label>
      {remote.first && (
        <small>
          {remote.coded
            ? 'You connect to this computer for the first time. Type its password only if your code was accepted there.'
            : 'You never connected to this computer, and it asked for no code. Type its password only if you made the link there yourself.'}
        </small>
      )}
      <Button disabled={held}>{remote.checking ? 'Checking…' : 'Connect'}</Button>
      {note && <small role="alert">{note}</small>}
    </form>
  )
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
  bare,
  id,
  gap
}: {
  remote: NonNullable<View['remote']>
  bare: boolean
  id: string
  gap?: string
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
      {remote.state === 'password' ? (
        <Password key={id} remote={remote} id={id} />
      ) : (
        <span>{words(remote)}</span>
      )}
      {remote.state === 'waiting' && remote.code && (
        <>
          <b className="remote-code">{remote.code}</b>
          <small>
            Type this code at the other computer yourself. Never type in a code that somebody sends
            you.
          </small>
        </>
      )}
      {remote.state === 'waiting' && gap && (
        <small>{gap} So it cannot be trusted: choose “Allow once” there.</small>
      )}
      {remote.state === 'ended' && (
        <small>
          {/removed|not allowed|^Refused/.test(remote.reason ?? '')
            ? 'Close this tab. To connect again, ask for a new link.'
            : 'Close this tab. To connect again, use “Your computers” or ask for a new link.'}
        </small>
      )}
    </div>
  )
}
