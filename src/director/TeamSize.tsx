import { Button } from '@/components/ui/button'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsSegmentedControl'
import { Picker } from './Picker'
import { command, report } from './client'
import {
  AUTOMATIC_LINE,
  FIRST_PUSH,
  initial,
  teamOf,
  type Preferences,
  type TeamMode
} from './preferences'

const LABELS: Record<TeamMode, string> = {
  automatic: 'Automatic',
  tell: 'Only tell me',
  off: 'Off'
}
const CAPS = [1, 2, 3, 4, 6, 8, 12, 16, 24]
const KEEPS = [0, 5, 10, 15, 20, 30, 50]

function change(s: Preferences, patch: Partial<Preferences>) {
  void command({ action: 'settings', settings: { ...s, ...patch } }).catch(report)
}
/** The three-way switch with its two numbers. Used by Settings and by the first-push notice. */
export function TeamChoice({ s = initial }: { s?: Preferences }) {
  const t = teamOf(s)
  return (
    <>
      <div className="line flex-wrap">
        Team size
        <SettingsSegmentedControl
          ariaLabel="Team size"
          wrap={false}
          value={t.mode}
          onChange={(team) => change(s, { team })}
          options={(Object.keys(LABELS) as TeamMode[]).map((v) => ({ value: v, label: LABELS[v] }))}
        />
      </div>
      <label className="line">
        At most
        <Picker
          label="At most agents"
          value={String(t.atMost ?? '')}
          choose={(v) => change(s, { atMost: v ? Number(v) : undefined })}
          rows={[
            { id: '', label: 'As many as fit' },
            ...CAPS.map((v) => ({ id: String(v), label: `${v} agents` }))
          ]}
        />
      </label>
      <label className="line">
        Keep for me
        <Picker
          label="Keep percent of my limits"
          value={String(t.keep)}
          choose={(v) => change(s, { keep: Number(v) })}
          rows={KEEPS.map((v) => ({ id: String(v), label: `${v}% of my limits` }))}
        />
      </label>
    </>
  )
}
export function TeamSize({ s }: { s?: Preferences }) {
  return (
    <section>
      <strong>Team size</strong>
      <TeamChoice s={s} />
      <p>{AUTOMATIC_LINE}</p>
    </section>
  )
}
/**
 * Said once, at the first push. Part F sets `show` (the first push has happened); the saved flag
 * `teamTold` makes it never come back after "Got it".
 */
export function FirstPush({ s = initial, show }: { s?: Preferences; show?: boolean }) {
  if (!show || s.teamTold) {
    return null
  }
  return (
    <div role="status" className="mb-3 grid min-w-0 gap-2 whitespace-normal">
      <p>{FIRST_PUSH}</p>
      <TeamChoice s={s} />
      <Button size="sm" className="justify-self-end" onClick={() => change(s, { teamTold: true })}>
        Got it
      </Button>
    </div>
  )
}
