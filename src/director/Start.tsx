import { useState } from 'react'
import { FolderChoice, Pickers, leaf } from '../../design/agent-map/Tabs'
import { modelLabel, type Program, type View, type Chat } from './shared'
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
  const options = view.available.flatMap((p) => {
    const list = (p === 'claude' ? a : b).choices.slice()
    if (agent === p && model && !list.some((x) => x.id === model)) {
      list.unshift({ id: model, label: modelLabel(model) })
    }
    return [{ agent: p, id: '', label: 'Default' }, ...list.map((x) => ({ ...x, agent: p }))]
  })
  return (
    <>
      <select
        aria-label="Model"
        value={agent ? `${agent}:${model ?? ''}` : ''}
        onChange={(e) => {
          if (e.target.value === 'other') {
            edit(true)
            return
          }
          const [name, id] = e.target.value.split(':')
          choose((name as Program) || undefined, id)
        }}
      >
        {inherited && <option value="">{inherited}</option>}
        {view.available.map((p) => (
          <optgroup key={p} label={p === 'claude' ? 'Claude' : 'OpenAI'}>
            {options
              .filter((x) => x.agent === p)
              .map((x) => (
                <option key={x.id} value={`${p}:${x.id}`}>
                  {x.label === 'Default' ? `${p} default` : x.label}
                </option>
              ))}
          </optgroup>
        ))}
        {agent && <option value="other">Other…</option>}
      </select>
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
    void command({ action: 'configure', run: view.board.run, agent, model, effort }).catch(report)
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
      effort={<Effort value={node.effort ?? ''} set={(v) => set(node.agent, node.model, v)} />}
    />
  )
}
