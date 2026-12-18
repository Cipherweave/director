import { missingReading } from './shared'
import { useEffect, useState } from 'react'
import { Input } from '@/components/ui/input'
import { command } from './client'
import { known, modelError, type Choice, type Program } from './shared'

export function useModels(agent: Program, enabled = true) {
  const [source, update] = useState<{ agent: Program; list: Choice[] }>()
  const [selected, select] = useState<{ agent: Program; id: string }>()
  const [custom, edit] = useState('')
  useEffect(() => {
    if (!agent || !enabled) {
      return
    }
    let active = true
    void command<Choice[]>({ action: 'models', agent })
      .catch(() => [])
      .then((list) => {
        if (active) {
          update({ agent, list })
        }
      })
    return () => {
      active = false
    }
  }, [agent, enabled])
  const list = source?.agent === agent ? source.list : undefined
  const choices = [...(list?.length ? list : (known[agent] ?? []))]
  const last = localStorage.getItem(`model.${agent}`)
  const index = choices.findIndex((c) => c.id === last)
  if (index > 0) {
    choices.unshift(...choices.splice(index, 1))
  }
  const preferred =
    index !== -1 ? choices[0].id : choices.find((c) => c.id === known[agent]?.[0]?.id)?.id
  const id = selected?.agent === agent ? selected.id : (preferred ?? '')
  const model = id === 'other' ? custom.trim() : id
  const error =
    id === 'other' && !model ? 'Enter a model ID.' : modelError(agent, model, list ?? [])
  return {
    id,
    model,
    choices,
    custom,
    edit,
    error,
    loading: !!agent && !list,
    choose: (value: string) => select({ agent, id: value })
  }
}

export function Models({ picker }: { picker: ReturnType<typeof useModels> }) {
  return (
    <div className="model-picker">
      <select aria-label="Model" value={picker.id} onChange={(e) => picker.choose(e.target.value)}>
        {picker.id === '' && <option value="">Program default</option>}
        {picker.choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
        {picker.id !== '' && <option value="">Program default</option>}
        <option value="other">Other…</option>
      </select>
      {picker.id === 'other' && (
        <Input
          aria-label="Model ID"
          placeholder="Model ID"
          value={picker.custom}
          maxLength={96}
          onChange={(e) => picker.edit(e.target.value)}
        />
      )}
      {picker.error && <small role="alert">{picker.error}</small>}
    </div>
  )
}

export function overrideAllowed(reason: string) {
  return !!reason && reason !== missingReading && !reason.startsWith('Waiting')
}
export function CapacityNotice({
  reason,
  allow,
  approve
}: {
  reason: string
  allow: boolean
  approve: (x: boolean) => void
}) {
  if (!reason) {
    return null
  }
  return (
    <div className="capacity-warning" role="status">
      {reason}
      {overrideAllowed(reason) && (
        <label>
          <input type="checkbox" checked={allow} onChange={(e) => approve(e.target.checked)} />
          Start anyway
        </label>
      )}
    </div>
  )
}
