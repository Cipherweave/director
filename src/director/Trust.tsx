import { useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { relayName } from './preferences'
import { Switch } from '@/components/ui/switch'
import { command, message, report } from './client'
import type { Visit } from './remote-trust'
import type { View } from './shared'

const tell = (action: string, more: object = {}) => void command({ action, ...more }).catch(report)
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: 'medium' })
const moment = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
export const CAN_WRITE = 'It can then run commands on this computer.'

/** Typed twice, at this computer only. What was typed is gone from here once it is set. */
export function PasswordFields({ label, done }: { label: string; done?: () => void }) {
  const [first, set] = useState('')
  const [second, again] = useState('')
  const [said, say] = useState('')
  const [busy, wait] = useState(false)
  async function save() {
    if (first !== second) {
      return say('The two are not the same.')
    }
    wait(true)
    try {
      await command({ action: 'sharePassword', text: first })
      set('')
      again('')
      say('')
      done?.()
    } catch (error) {
      say(message(error))
    }
    wait(false)
  }
  return (
    <form
      className="trust-password"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <Input
        type="password"
        autoComplete="new-password"
        aria-label="New password"
        placeholder="New password, 12 characters or more"
        value={first}
        onChange={(e) => set(e.target.value)}
      />
      <Input
        type="password"
        autoComplete="new-password"
        aria-label="The same password again"
        placeholder="The same again"
        value={second}
        onChange={(e) => again(e.target.value)}
      />
      {said && <small role="alert">{said}</small>}
      <Button variant="outline" size="sm" disabled={busy || !first || !second}>
        {busy ? 'Saving…' : label}
      </Button>
    </form>
  )
}
const words = (v: Visit) =>
  v.wrong
    ? `${v.name}: wrong password${v.wrong > 1 ? `, ${v.wrong} times` : ''}`
    : `${v.name} connected${v.twice ? ' a second time, the first connection was ended' : ''} · ${v.write ? 'can write' : 'view only'}`

/** Says who connected, also what happened while nobody sat here, until it is closed. */
export function Visitors({ view }: { view: View }) {
  const trust = view.share?.trust
  const last = trust?.visits.at(-1)
  if (!trust?.fresh || !last) {
    return null
  }
  return (
    <div className="visitors" role="status">
      <span>
        {words(last)}
        <small>
          {moment(last.at)}
          {trust.fresh > 1 && ` · ${trust.fresh - 1} more in Settings, Sharing`}
        </small>
      </span>
      <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => tell('shareSeen')}>
        <X />
      </Button>
    </div>
  )
}
/** In the top bar of every tab, for as long as somebody is connected. */
export function GuestMark({ view }: { view: View }) {
  const guests = view.share?.guests ?? []
  if (!guests.length) {
    return null
  }
  const names = guests.map((g) => `${g.name} (${g.rights === 'full' ? 'can write' : 'view only'})`)
  return (
    <span className="remote-mark" title={`Connected to this computer: ${names.join(', ')}`}>
      <b className="guest-mark">
        {guests.length > 1 ? `${guests.length} connected` : `${guests[0].name} connected`}
      </b>
    </span>
  )
}
/** Settings: who may come back to this computer, and the password that is asked each time. */
function RelayField({ relay, save }: { relay: string; save: (p: { relay: string }) => void }) {
  const [text, set] = useState(relay)
  const name = relayName(text)
  return (
    <section>
      <strong>Relay</strong>
      <p>
        With a relay, a Director you share can be opened from any network. The relay passes on only
        encrypted data it cannot read. Leave this empty to share on your own network only.
      </p>
      <form
        className="relay-field"
        onSubmit={(e) => {
          e.preventDefault()
          if (name !== undefined) {
            set(name)
            save({ relay: name })
          }
        }}
      >
        <Input
          aria-label="Address of the relay"
          placeholder="https://relay.example.com"
          autoComplete="off"
          spellCheck={false}
          maxLength={280}
          value={text}
          onChange={(e) => set(e.target.value)}
        />
        <Button variant="outline" size="sm" disabled={name === undefined || name === relay}>
          Save
        </Button>
      </form>
      {name === undefined && (
        <p role="alert">Enter the address of a relay, such as https://relay.example.com.</p>
      )}
      <p>A Director that is shared now keeps its way until you stop sharing it.</p>
    </section>
  )
}
export function TrustSettings({
  view,
  relay,
  save
}: {
  view: View
  relay: string
  save: (p: { relay: string }) => void
}) {
  const trust = view.share?.trust
  const [setting, set] = useState(false)
  const [removing, remove] = useState('')
  const [moving, move] = useState(false)
  if (!trust) {
    return null
  }
  return (
    <>
      {trust.clock && (
        <p role="alert">
          The clock of this computer was put back, so no trusted device is let in. Set the clock
          right. If it is right now, set the password again.
        </p>
      )}
      <section>
        <strong>Password of this computer</strong>
        <p>
          A trusted device is asked for it each time it connects, after an hour without use, and
          once a day. It can be set only here. If you forget it, set a new one.
        </p>
        {setting ? (
          <PasswordFields
            label={trust.password ? 'Change password' : 'Set password'}
            done={() => set(false)}
          />
        ) : (
          <div className="line">
            {trust.password ? 'A password is set.' : 'No password yet: no device can be trusted.'}
            <Button variant="outline" size="sm" onClick={() => set(true)}>
              {trust.password ? 'Change' : 'Set password'}
            </Button>
          </div>
        )}
        {setting && trust.password && <p>Changing it ends all open connections.</p>}
      </section>
      <section>
        <strong>Trusted devices</strong>
        <p>
          Share a Director, open the link on the other computer and choose “Trust this device” here.
          Trust ends by itself after three months.
        </p>
        {trust.devices.map((d) => (
          <div className="line" key={d.id}>
            <span>
              {d.name}
              <small>
                Last used {moment(d.last)} · trusted until {day(d.ends)}
              </small>
            </span>
            <label className="trust-write" title={CAN_WRITE}>
              Can write
              <Switch
                aria-label={`${d.name} can write`}
                checked={d.write}
                onCheckedChange={(write) => tell('shareWrite', { id: d.id, write })}
              />
            </label>
            <Button
              variant={removing === d.id ? 'destructive' : 'outline'}
              size="sm"
              onClick={() => (removing === d.id ? tell('shareRemove', { id: d.id }) : remove(d.id))}
            >
              {removing === d.id ? 'Remove now' : 'Remove'}
            </Button>
            {removing === d.id && (
              <small className="trust-undo">
                It is disconnected at once. What it did on this computer before stays.
              </small>
            )}
          </div>
        ))}
        {trust.devices.length > 0 && (
          <p>“Can write” means that the device can run commands on this computer.</p>
        )}
      </section>
      <section>
        <label className="line">
          <strong>Stay reachable for trusted devices</strong>
          <Switch
            aria-label="Stay reachable for trusted devices"
            checked={trust.stay}
            onCheckedChange={(force) => tell('shareStay', { force })}
          />
        </label>
        <p>
          What you share now is shared again when Director starts, for trusted devices only: there
          is no link and nobody new can ask. This computer must be on, awake, online and signed in,
          with Director open.
        </p>
      </section>
      <RelayField relay={relay} save={save} />
      {relay && (
        <section>
          <div className="line">
            <strong>Address of this computer at the relay</strong>
            <Button
              variant={moving ? 'destructive' : 'outline'}
              size="sm"
              onClick={() => {
                move(!moving)
                if (moving) {
                  tell('shareNewAddress')
                }
              }}
            >
              {moving ? 'Change it now' : 'New address'}
            </Button>
          </div>
          <p>
            Whoever once had a link knows this address. They cannot get in with it, but they can
            keep the way through the relay busy. A new address ends that. It also ends all
            connections through the relay, and every trusted device needs a new link afterwards.
          </p>
        </section>
      )}
      <section>
        <strong>Last connections</strong>
        {!trust.visits.length && <p>Nobody has connected yet.</p>}
        {trust.visits.toReversed().map((v) => (
          <div className="line" key={`${v.at} ${v.name}`}>
            {words(v)}
            <small>{moment(v.at)}</small>
          </div>
        ))}
      </section>
      {view.share?.openKey && (
        <p>
          This system has no safe place for keys. The key of this computer is kept in a file only
          your account can read.
        </p>
      )}
    </>
  )
}
