import { Picker, modelRows } from './Picker'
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
  inherited
}: {
  view: View
  agent?: Program
  model?: string
  choose: (a?: Program, m?: string) => void
  inherited?: string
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
        label="Model"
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
          const [name, id] = value.split(':')
          choose((name as Program) || undefined, id)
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
  function set(agent = node.agent, model = node.model, effort = node.effort) {
    void command({
      action: 'configure',
      run: view.board.run,
      agent,
      model,
      effort: effortFor(model, agent, effort)
    }).catch(report)
  }
  return (
    <Pickers
      folder={
        view.draft ? (
          <FolderChoice
            folder={view.folder}
            recent={view.recent}
            choose={(text) =>
              void command({ action: 'folder', text, run: view.board.run }).catch(report)
            }
          />
        ) : (
          <span title={view.folder}>{leaf(view.folder)}</span>
        )
      }
      model={<ModelList view={view} agent={node.agent} model={node.model} choose={set} />}
      effort={
        <Effort
          model={node.model}
          agent={node.agent}
          value={node.effort ?? ''}
          set={(v) => set(node.agent, node.model, v)}
        />
      }
    />
  )
}
