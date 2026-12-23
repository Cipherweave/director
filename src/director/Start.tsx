import { Picker, modelRows } from './Picker'
import { Folder } from 'lucide-react'
import { useState } from 'react'
import { FolderChoice, Pickers, leaf } from '../../design/agent-map/Tabs'
import { effortFor, modelLabel, type Program, type View, type Chat } from './shared'
import { command, report } from './client'
import { Effort } from './Controls'
import { useModels } from './Models'
export function ModelList({
  view,
  agent,
  model,
  choose,
  inherited,
  label = 'Model',
  session = false
}: {
  session?: boolean
  view: View
  agent?: Program
  model?: string
  choose: (a?: Program, m?: string) => void
  inherited?: string
  label?: string
}) {
  const a = useModels('claude', view.available.includes('claude'))
  const b = useModels('codex', view.available.includes('codex'))
  const [custom, edit] = useState(false)
  const options = (['claude', 'codex'] as const)
    .filter((p) => view.available.includes(p))
    .flatMap((p) => {
      const list = (p === 'claude' ? a : b).choices.slice()
      if (agent === p && model && !list.some((x) => x.id === model)) {
        list.unshift({ id: model, label: modelLabel(model) })
      }
      return modelRows(p, list, `${p}:`)
    })
  return (
    <>
      <Picker
        label={label}
        blank={session && !model}
        filter
        value={agent ? `${agent}:${model ?? ''}` : ''}
        rows={[
          ...(inherited ? [{ id: '', label: inherited }] : []),
          ...options,
          ...(agent ? [{ id: 'other', label: 'Other…' }] : [])
        ]}
        choose={(value) => {
          if (value === 'other') {
            edit(true)
            return
          }
          edit(false)
          if (!value) {
            choose()
            return
          }
          const separator = value.indexOf(':')
          choose(value.slice(0, separator) as Program, value.slice(separator + 1))
        }}
      />
      {custom && (
        <input
          aria-label="Model ID"
          placeholder="Model ID"
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              choose(agent, e.currentTarget.value.trim())
              edit(false)
            }
            if (e.key === 'Escape') {
              edit(false)
            }
          }}
        />
      )}
    </>
  )
}
export function SessionOptions({ view, node }: { view: View; node: Chat }) {
  const model = node.reported?.model || node.model
  const effort = node.reported?.effort || node.effort
  function set(agent = node.agent, nextModel = model, nextEffort = effort) {
    void command({
      action: 'configure',
      run: view.board.run,
      id: node.id,
      agent,
      model: nextModel,
      effort: effortFor(nextModel, agent, nextEffort)
    }).catch(report)
  }
  return (
    <Pickers
      folder={
        view.draft && !node.parent ? (
          <FolderChoice
            folder={view.folder}
            recent={view.recent}
            choose={(text) =>
              void command({
                action: 'folder',
                text,
                run: view.board.run
              }).catch(report)
            }
          />
        ) : (
          <span className="session-folder" title={node.folder || view.folder}>
            <Folder />
            <span>{leaf(node.folder || view.folder)}</span>
          </span>
        )
      }
      model={<ModelList view={view} agent={node.agent} model={model} choose={set} session />}
      effort={
        <Effort
          model={model}
          session
          agent={node.agent}
          value={effort ?? ''}
          set={(v) => set(node.agent, model, v)}
        />
      }
    />
  )
}
