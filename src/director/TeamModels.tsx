import { ModelList } from './Start'
import { Effort } from './Controls'
import { initial, type Preset } from './preferences'
import { command, report } from './client'
import type { View } from './shared'

export function PresetModel({
  view,
  kind,
  preset,
  change
}: {
  view: View
  kind: 'director' | 'manager' | 'helper'
  preset: Preset
  change: (value: Preset) => void
}) {
  return (
    <div className="line">
      <ModelList
        view={view}
        label={`${kind === 'director' ? 'Director' : kind === 'manager' ? 'Manager' : 'Helper'} model`}
        agent={preset.agent}
        model={preset.model}
        inherited={kind === 'director' ? 'Last model' : 'Parent model'}
        choose={(agent, model) => change({ agent, model, effort: undefined })}
      />
      <Effort
        agent={preset.agent}
        model={preset.model}
        value={preset.effort ?? ''}
        set={(effort) => change({ effort })}
      />
    </div>
  )
}

export function TeamModels({ view }: { view: View }) {
  const settings = view.settings ?? initial
  return (
    <section aria-label="Team models">
      {(['manager', 'helper'] as const).map((kind) => (
        <section key={kind}>
          <strong>{kind === 'manager' ? 'Managers' : 'Helpers'}</strong>
          <PresetModel
            view={view}
            kind={kind}
            preset={settings[kind]}
            change={(patch) =>
              void command({
                action: 'settings',
                settings: { ...settings, [kind]: { ...settings[kind], ...patch } }
              }).catch(report)
            }
          />
        </section>
      ))}
      <p>Each model you choose can receive the work assigned to it. Change these in Settings.</p>
    </section>
  )
}
