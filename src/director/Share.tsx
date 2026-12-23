import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { command, report } from './client'
import { copyText } from './Copy'
import { PhoneShare } from './PhoneShare'
import type { View } from './shared'

export const REACH =
  'Works only when the two computers can reach each other: the same network, or a VPN such as Tailscale or WireGuard. Nothing passes through a server.'
const share = (action: string, more: object = {}) => void command({ action, ...more }).catch(report)
function Left({ until }: { until: number }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const left = Math.max(0, Math.ceil((until - now) / 1000))
  return left ? (
    <>
      valid {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}, works once
    </>
  ) : (
    <>expired</>
  )
}
/** The panel behind "Share this Director": off until Share is pressed, and plain about what it opens. */
export function SharePanel({ view, close }: { view: View; close: () => void }) {
  const state = view.share
  const dialog = useRef<HTMLDialogElement>(null)
  const [address, pick] = useState('')
  const [rights, choose] = useState('full')
  const [unasked, skip] = useState(false)
  const [copied, mark] = useState(false)
  // What goes wrong is said here, in the panel: the window's own error line sits behind it.
  const [error, fail] = useState('')
  useEffect(() => {
    dialog.current?.showModal()
    const failed = (e: Event) => fail(String((e as CustomEvent).detail ?? ''))
    window.addEventListener('failure', failed)
    return () => window.removeEventListener('failure', failed)
  }, [])
  // Closed at once, not when the browser gets round to saying so: it can be opened again right away.
  const shut = () => {
    dialog.current?.close()
    close()
  }
  const on = view.share?.on,
    link = view.share?.link,
    wall = view.share?.firewall
  // Windows is asked about its firewall before a link is made: that takes a moment.
  const [busy, wait] = useState(false)
  useEffect(() => {
    fail('')
    wait(false)
  }, [on, link, wall])
  useEffect(() => wait(false), [error])
  if (!state) {
    return null
  }
  const to = address || (state.fixed ? state.address : state.addresses[0]?.address)
  const usable = !!state.link
  return (
    <dialog ref={dialog} className="confirm-tab share-panel" onClose={close}>
      <strong>Share this Director</strong>
      <p>
        Another computer with Director can open this Director and work in it as if it sat here: it
        can type to the agents and use the terminal.
      </p>
      {state.notice && <p role="alert">{state.notice}</p>}
      {error && (
        <p role="alert" className="share-error">
          {error}
        </p>
      )}
      {state.on ? (
        <>
          <label>
            Link
            <span className="share-link">
              <input
                readOnly
                aria-label="Link"
                value={usable ? state.link : ''}
                placeholder={state.used ? 'This link was used.' : 'This link has expired.'}
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                size="sm"
                disabled={!usable}
                onClick={() => {
                  void copyText(state.link ?? '')
                  mark(true)
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </span>
          </label>
          <small className="share-code">
            {usable && state.code ? (
              <>
                Code <b>{state.code}</b> · <Left until={state.expires ?? 0} />
                {state.confirm ? '' : ' · no confirmation needed'}
              </>
            ) : (
              'A link lets one new device in. Make a new one for another device.'
            )}
          </small>
          <label className="share-check">
            <input type="checkbox" checked={unasked} onChange={(e) => skip(e.target.checked)} />
            No confirmation needed for the next link
          </label>
          <div className="line">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                mark(false)
                share('shareLink', { force: unasked })
              }}
            >
              New link
            </Button>
            <span className="screen-toggle" role="group" aria-label="Rights">
              {['full', 'view'].map((r) => (
                <button
                  key={r}
                  aria-pressed={state.rights === r}
                  onClick={() => share('shareRights', { text: r })}
                >
                  {r === 'full' ? 'Full control' : 'View only'}
                </button>
              ))}
            </span>
          </div>
          <small>
            Listening on {state.address}, port {state.port}.
          </small>
          <PhoneShare state={state} />
          <strong className="share-head">Shared with</strong>
          {!state.devices.length && <small>No device yet.</small>}
          {state.devices.map((d) => (
            <div className="share-device" key={d.id}>
              <span>{d.name}</span>
              <small>
                {[
                  d.connected ? 'connected' : '',
                  d.always ? 'always allowed' : d.stays ? 'until sharing stops' : 'this time'
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              <Button variant="ghost" size="sm" onClick={() => share('shareRemove', { id: d.id })}>
                Remove
              </Button>
            </div>
          ))}
        </>
      ) : (
        <>
          <label>
            Address in the link
            <select
              aria-label="Address in the link"
              value={to}
              disabled={state.fixed}
              onChange={(e) => pick(e.target.value)}
            >
              {state.addresses.map((a) => (
                <option key={a.address} value={a.address}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <span className="screen-toggle" role="group" aria-label="Rights">
            {['full', 'view'].map((r) => (
              <button key={r} aria-pressed={rights === r} onClick={() => choose(r)}>
                {r === 'full' ? 'Full control' : 'View only'}
              </button>
            ))}
          </span>
          <label className="share-check">
            <input type="checkbox" checked={unasked} onChange={(e) => skip(e.target.checked)} />
            No confirmation needed for this link
          </label>
          <small>
            {unasked
              ? 'Whoever has the link gets in without a click here. Use it when nobody is at this computer.'
              : 'A new device also needs a click on Allow at this computer.'}
          </small>
          {wall?.address === to && (
            <div className="share-firewall" role="alert">
              <p>
                {wall.network === 'private'
                  ? 'Windows Firewall is blocking other computers from reaching Director.'
                  : 'Windows treats the network of this address as public, and its firewall keeps other computers from reaching Director there. Set that network to Private in Windows, or choose another address.'}
                {wall.declined && ' Windows did not give permission: nothing was changed.'}
              </p>
              {wall.network === 'private' && (
                <small>
                  “Allow it” makes Windows ask for permission to let this program be reached on
                  private networks only
                  {wall.blockRule
                    ? ', and to switch off the block it put on this program there.'
                    : '.'}
                </small>
              )}
              <div className="line">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    share('shareStart', { text: to, name: rights, force: unasked, anyway: true })
                  }
                >
                  Share anyway
                </Button>
                {wall.network === 'private' && (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => (wait(true), share('shareAllow'))}
                  >
                    Allow it
                  </Button>
                )}
              </div>
            </div>
          )}
        </>
      )}
      <small>{REACH}</small>
      <div className="line">
        {state.on ? (
          <Button variant="outline" onClick={() => share('shareStop')}>
            Stop sharing
          </Button>
        ) : (
          <Button variant="ghost" onClick={shut}>
            Cancel
          </Button>
        )}
        {state.on ? (
          <Button autoFocus onClick={shut}>
            Done
          </Button>
        ) : (
          <Button
            autoFocus
            disabled={!to || busy}
            onClick={() => {
              wait(true)
              share('shareStart', { text: to, name: rights, force: unasked })
            }}
          >
            {busy && view.windows && !to?.startsWith('127.')
              ? 'Checking Windows Firewall…'
              : 'Share'}
          </Button>
        )}
      </div>
    </dialog>
  )
}
/** A new device asks: this computer's person decides, whichever tab is open. */
export function Allow({ view }: { view: View }) {
  const asking = view.share?.asking
  const dialog = useRef<HTMLDialogElement>(null)
  const device = asking?.device
  useEffect(() => {
    if (device) {
      dialog.current?.showModal()
    } else {
      dialog.current?.close()
    }
  }, [device])
  const answer = (text: string) =>
    share('shareAnswer', { run: asking?.run, id: asking?.device, text })
  return (
    <dialog
      ref={dialog}
      className="confirm-tab share-panel allow-device"
      onCancel={(e) => e.preventDefault()}
    >
      <strong>
        Allow {asking?.name} to {asking?.rights === 'view' ? 'view' : 'control'} this Director?
      </strong>
      <p>
        It used the link with code <b>{asking?.code}</b>.
        {asking?.rights === 'view'
          ? ' It can look, not type.'
          : asking?.phone
            ? ' It can read the chats and write to the agents.'
            : ' It can type to the agents and run commands in the terminal of this computer.'}
      </p>
      <p>
        {asking?.phone
          ? 'A phone disconnects whenever its screen turns off. Allow once ends there. Allow while shared lets it come back by itself until you stop sharing.'
          : 'Allow once ends when it disconnects. Always allow lets this device come back by itself while sharing is on, and does not ask again when it brings a later link for this Director.'}
      </p>
      <div className="line">
        <Button variant="ghost" onClick={() => answer('deny')}>
          Deny
        </Button>
        <Button variant={asking?.phone ? 'default' : 'outline'} onClick={() => answer('always')}>
          {asking?.phone ? 'Allow while shared' : 'Always allow'}
        </Button>
        <Button
          autoFocus
          variant={asking?.phone ? 'outline' : 'default'}
          onClick={() => answer('once')}
        >
          Allow once
        </Button>
      </div>
    </dialog>
  )
}
