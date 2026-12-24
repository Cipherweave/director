import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { command, message, report } from './client'
import { copyText } from './Copy'
import { PhoneShare } from './PhoneShare'
import { CAN_WRITE, PasswordFields } from './Trust'
import { leaf } from '../../design/agent-map/Tabs'
import type { View } from './shared'

const REACH =
  'Works only when the two computers can reach each other: the same network, or a VPN such as Tailscale or WireGuard. Nothing passes through a server.'
const RELAYED =
  'Works from any network. The relay passes on only encrypted data that it cannot read.'
const WAY = {
  connecting: 'Connecting to the relay…',
  open: 'Connected to the relay.',
  lost: 'The connection to the relay is lost. Trying again.',
  refused: 'The relay refused this computer. Stop sharing and share again.'
}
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
  // A device that gets in without a click here only looks, unless that is chosen as well.
  const [write, may] = useState(false)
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
    // That a stop could not be saved is said after it stopped: it stays.
    if (on) {
      fail('')
    }
    wait(false)
  }, [on, link, wall])
  useEffect(() => wait(false), [error])
  if (!state) {
    return null
  }
  const to = state.fixed ? state.address : address || state.addresses[0]?.address
  const usable = !!state.link
  // Anybody can knock at a relay, so there the person at this computer always decides.
  const relayed = to === 'relay'
  const force = unasked && !relayed
  const writes = (
    <label className="share-check">
      <input type="checkbox" checked={write} onChange={(e) => may(e.target.checked)} />
      It can write. {CAN_WRITE}
    </label>
  )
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
            {usable ? (
              <>
                <Left until={state.expires ?? 0} />
                {state.confirm ? '' : ' · no confirmation needed'}
              </>
            ) : (
              'A link lets one new device in. A trusted device needs none.'
            )}
          </small>
          {!relayed && (
            <label className="share-check">
              <input type="checkbox" checked={unasked} onChange={(e) => skip(e.target.checked)} />
              No confirmation needed for the next link
            </label>
          )}
          {force && state.rights === 'full' && writes}
          <div className="line">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                mark(false)
                share('shareLink', { force, write })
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
            {relayed
              ? WAY[state.reach ?? 'connecting']
              : `Listening on ${state.address}, port ${state.port}.`}
          </small>
          <PhoneShare state={state} />
          <strong className="share-head">Connected</strong>
          {!state.devices.length && <small>Nobody.</small>}
          {state.devices.map((d) => (
            <div className="share-device" key={d.id}>
              <span>{d.name}</span>
              <small>{d.rights === 'full' ? 'can write' : 'view only'}</small>
              <Button variant="ghost" size="sm" onClick={() => share('shareRemove', { id: d.id })}>
                Remove
              </Button>
            </div>
          ))}
          <small>Trusted devices and the password are in Settings, Sharing.</small>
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
          {!relayed && (
            <label className="share-check">
              <input type="checkbox" checked={unasked} onChange={(e) => skip(e.target.checked)} />
              No confirmation needed for this link
            </label>
          )}
          {force && rights === 'full' && writes}
          <small>
            {force
              ? 'Whoever has the link gets in without a click here. Use it when nobody is at this computer.'
              : 'A new device also has to be allowed at this computer, and starts as view only.'}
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
                    share('shareStart', {
                      text: to,
                      name: rights,
                      force,
                      write,
                      anyway: true
                    })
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
      <small>{relayed ? RELAYED : REACH}</small>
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
              fail('')
              share('shareStart', { text: to, name: rights, force, write })
            }}
          >
            {busy && view.windows && !relayed && !to?.startsWith('127.')
              ? 'Checking Windows Firewall…'
              : 'Share'}
          </Button>
        )}
      </div>
    </dialog>
  )
}
/**
 * A new device asks: this computer's person decides, whichever tab is open. Only the field for the
 * code has the focus, and nothing lets anybody in before the code is right: an Enter that was meant
 * for a chat does nothing.
 */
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
  return (
    <dialog
      ref={dialog}
      className="confirm-tab share-panel allow-device"
      onCancel={(e) => e.preventDefault()}
    >
      {asking && (
        <Ask
          key={asking.device}
          asking={asking}
          folder={view.tabs?.find((t) => t.id === asking.run)?.folder}
          password={!!view.share?.trust.password}
        />
      )}
    </dialog>
  )
}
function Ask({
  asking,
  folder,
  password
}: {
  asking: NonNullable<NonNullable<View['share']>['asking']>
  folder?: string
  password: boolean
}) {
  const [code, set] = useState('')
  const [write, may] = useState(false)
  // Trust needs a password: without one it is set right here.
  const [first, need] = useState(false)
  const [error, fail] = useState('')
  const { run, device, right, phone } = asking
  const say = (action: string, more: object) =>
    void command({ action, run, id: device, ...more }).catch((e) => fail(message(e)))
  const answer = (text: string) => say('shareAnswer', { text, write })
  const letters = code.replace(/[^A-Za-z0-9]/g, '')
  return (
    <>
      <strong>
        {asking.again ? 'A phone you allowed before' : `A new ${phone ? 'phone' : 'computer'}`}{' '}
        wants to connect
      </strong>
      <p>
        It asks for the Director <b title={folder}>{leaf(folder ?? '')}</b>,{' '}
        {asking.relay ? 'through the relay' : `on your network, from ${asking.ip}`}.
        {asking.again && ' It was not used for an hour.'}
      </p>
      <p>
        It calls itself “{asking.name}”. Type the code you see on your own{' '}
        {phone ? 'phone' : 'laptop'}, never one somebody sends you.
      </p>
      {right ? (
        <p role="status">The code is right.</p>
      ) : (
        <form
          className="share-link"
          onSubmit={(e) => {
            e.preventDefault()
            if (letters.length === 6) {
              say('shareCode', { text: code })
              set('')
            }
          }}
        >
          <input
            autoFocus
            autoComplete="off"
            spellCheck={false}
            maxLength={7}
            aria-label="Code on the other screen"
            placeholder="Code"
            value={code}
            onChange={(e) => set(e.target.value.toUpperCase())}
          />
          <Button size="sm" variant="outline" disabled={letters.length !== 6}>
            Check
          </Button>
        </form>
      )}
      {asking.wrong > 0 && !right && (
        <p role="alert">
          That is not the code. {asking.wrong > 1 ? 'One more try' : 'Two more tries'}, then the
          link is spent.
        </p>
      )}
      {asking.rights === 'full' ? (
        <label className="share-check">
          <input type="checkbox" checked={write} onChange={(e) => may(e.target.checked)} />
          Can write. {CAN_WRITE}
        </label>
      ) : (
        <p>It can look, not write.</p>
      )}
      <p>
        {phone
          ? 'A phone disconnects whenever its screen turns off. Allow once ends there. Allow while shared lets it come back by itself until you stop sharing; one that can write asks again after an hour without use.'
          : asking.keyless
            ? 'Allow once ends when it disconnects, after an hour without use, and after a day. This device cannot be trusted: it has no safe place for its key.'
            : 'Allow once ends when it disconnects, after an hour without use, and after a day. A trusted device can come back for three months, each time with the password of this computer.'}
      </p>
      {first && !password && <PasswordFields label="Set password" />}
      {first && password && right && (
        <p role="status">The password is set. Choose “Trust this device” to go on.</p>
      )}
      {error && (
        <p role="alert" className="share-error">
          {error}
        </p>
      )}
      <div className="line">
        <Button variant="ghost" onClick={() => answer('deny')}>
          Deny
        </Button>
        {!asking.keyless && (
          <Button
            variant="outline"
            disabled={!right || (first && !password)}
            onClick={() => (phone ? answer('while') : password ? answer('trust') : need(true))}
          >
            {phone ? 'Allow while shared' : 'Trust this device'}
          </Button>
        )}
        <Button variant="outline" disabled={!right} onClick={() => answer('once')}>
          Allow once
        </Button>
      </div>
    </>
  )
}
