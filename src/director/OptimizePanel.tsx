import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { command, message, report } from './client'
import type { View } from './shared'
import { called } from '../shared/agent-map/names'
import {
  facts,
  limit,
  size,
  suggestions,
  trimPossible,
  type Plan,
  type Reading
} from './optimize-report'

function comparison(before: Reading, after?: Reading) {
  const first = facts(before)
  const next = after && facts(after)
  return (section: 'groups' | 'rows') => {
    const a = new Map(first[section]),
      b = new Map(next?.[section])
    return [...new Set([...a.keys(), ...b.keys()])].map((name) => (
      <tr key={name} className="border-b border-border">
        <td className="py-1 pr-2 wrap-anywhere">{name}</td>
        <td className="text-right">{a.get(name) ?? 'Not listed'}</td>
        {after && <td className="text-right">{b.get(name) ?? 'Not listed'}</td>}
      </tr>
    ))
  }
}
function Report({ view, plan }: { view: View; plan: Plan }) {
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const before = plan.readings[2]
  const last = plan.after ?? before
  if (!before) {
    return <p role="status">{plan.step}</p>
  }
  const { detail: d } = last
  const { large, recording, startup } = suggestions(last)
  const remote = !!view.remote
  const compare = comparison(before, plan.after)
  const names = view.board.nodes.filter((n) => plan.eligible.includes(n.session!)).map(called)
  async function act(action: string, text?: string) {
    setBusy(true)
    fail('')
    try {
      await command({ action, id: plan.id, text, run: view.board.run })
    } catch (e) {
      fail(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div role="status" className="grid gap-1">
        <strong>{plan.result ?? limit(last)}</strong>
        {plan.outcome && <span>{plan.outcome}</span>}
        {plan.issue && <span>{plan.issue}</span>}
        {!plan.ready && !plan.done && <span>{plan.step}</span>}
      </div>
      <table className="w-full text-sm tabular-nums">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="text-left font-medium">Computer</th>
            <th className="text-right font-medium">{plan.after ? 'Before' : 'Latest'}</th>
            {plan.after && <th className="text-right font-medium">After</th>}
          </tr>
        </thead>
        <tbody>
          {compare('rows')}
          <tr>
            <th scope="rowgroup" className="pt-3 pb-1 text-left font-medium">
              Memory breakdown
            </th>
          </tr>
          {compare('groups')}
        </tbody>
      </table>
      <div className="grid gap-1 text-xs text-muted-foreground">
        <span>
          Room across three checks · {plan.readings.map((r) => facts(r).rows[0][1]).join(' → ')}
        </span>
        <span>
          Programs can share memory. {last.sample?.wsl ? 'Ubuntu totals include its agents. ' : ''}
          File cache is reusable.
        </span>
        {plan.readings
          .concat(plan.after ?? [])
          .some((r) => !r.sample || Object.values(r.sample.miss).some((n) => n > 0)) && (
          <span>Some readings are missing. Run Optimize again to retry.</span>
        )}
      </div>
      {d.windows ? (
        <div className="grid gap-2 text-sm">
          <strong>Windows</strong>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Background recording{' '}
              {d.recording == null ? 'unavailable' : d.recording ? 'on' : 'off'} · Service{' '}
              {size(d.capture)}
            </span>
            {recording && !remote && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act('optimizeSettings', 'recording')}
              >
                Recording settings
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Running at startup ·{' '}
              {!d.startupKnown || !startup
                ? 'Unavailable'
                : startup.map((p) => `${p.name} ${size(p.bytes)}`).join(', ') || 'No matches found'}
            </span>
            {!!startup?.length && !remote && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act('optimizeSettings', 'startup')}
              >
                Startup apps
              </Button>
            )}
          </div>
          {!d.installed && (
            <span>
              {d.installed === false
                ? 'Ubuntu is not installed.'
                : 'Ubuntu installation unavailable.'}
            </span>
          )}
          {d.installed && !last.sample?.wsl && (
            <span>Ubuntu readings unavailable. Check again with an Ubuntu session open.</span>
          )}
          {remote && <span>Open Windows settings or clean up files on the host computer.</span>}
        </div>
      ) : (
        <span className="text-muted-foreground">
          Windows settings and Ubuntu disk cleanup require Director on Windows.
        </span>
      )}
      {!!large?.length && (
        <p>
          Other programs over 1 GB · {large.map((p) => `${p.name} ${size(p.bytes)}`).join(', ')}
        </p>
      )}
      {!plan.issue && !plan.cleanup && (
        <span className="text-muted-foreground">No old Director files verified for removal.</span>
      )}
      {plan.ready && (
        <div className="grid gap-3 border-t pt-3">
          {!!names.length && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Close {names.join(', ')}? Chats stay saved.</span>
              <Button size="sm" disabled={busy} onClick={() => void act('approve')}>
                Approve
              </Button>
            </div>
          )}
          {!remote && !!plan.cleanup && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Old Director updates · {size(plan.cleanup)}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act('removeUpdates')}
              >
                Remove old updates
              </Button>
            </div>
          )}
          {!remote && trimPossible(before) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Return unused disk space to Windows? This runs fstrim as root in Ubuntu.</span>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void act('trimUbuntu', 'yes')}
              >
                Yes, trim Ubuntu
              </Button>
            </div>
          )}
          <small>After one action, Director checks again in 20 seconds.</small>
        </div>
      )}
      {error && <span role="alert">{error}</span>}
    </>
  )
}
export function OptimizePanel({ view, start }: { view: View; start: () => void }) {
  const plan = view.plan
  const [open, show] = useState(false)
  function check() {
    if (!view.board.nodes.length) {
      start()
      return
    }
    show(true)
    if (!plan || plan.done) {
      start()
    }
  }
  return (
    <>
      <button className="sys-go" onClick={check}>
        {plan && !plan.done ? 'Review' : 'Optimize'}
      </button>
      {plan?.result && (
        <button className="sys-go" onClick={() => show(true)}>
          Results
        </button>
      )}
      {plan && (
        <Dialog open={open} onOpenChange={show}>
          <DialogContent
            surface="security"
            scrollable
            showCloseButton={false}
            className="sm:max-w-xl text-sm wrap-anywhere"
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <DialogTitle>Optimize</DialogTitle>
            <DialogDescription>
              {plan.after
                ? 'Before and after your action'
                : plan.readings.length === 3
                  ? 'Three readings over about 10 seconds'
                  : 'Checking the computer over about 10 seconds'}
            </DialogDescription>
            <Report key={plan.id} view={view} plan={plan} />
            <div className="flex justify-end gap-2">
              {!plan.done && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    void command({ action: 'cancel', id: plan.id, run: view.board.run }).catch(
                      report
                    )
                    show(false)
                  }}
                >
                  {plan.ready ? 'Decline' : 'Stop'}
                </Button>
              )}
              <Button variant="outline" onClick={() => show(false)}>
                Close
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
