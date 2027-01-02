import type { Chat, Command, Program, View } from './shared'
import type { Preset } from './preferences'
import { shortModel } from '../shared/agent-map/layers'
export type Choice = { id: string; label: string; efforts?: string[] }
export function efforts(id = '', agent?: Program) {
  if (/haiku-4-5|sonnet-4-5|opus-4-1|claude-3/i.test(id)) {
    return []
  }
  const basic = ['low', 'medium', 'high']
  if (/opus-4-5/i.test(id)) {
    return basic
  }
  return [...basic, 'xhigh', ...(agent === 'codex' ? [] : ['max'])]
}
export function effortFor(id: string, agent: Program, value?: string) {
  return value && efforts(id, agent).includes(value) ? value : undefined
}
/** A level somebody named in a command: one that does not exist is said, not left out. */
export function namedEffort(id: string, agent: Program, value: string) {
  const all = efforts(id, agent)
  if (value && !all.includes(value)) {
    throw new Error(
      all.length
        ? `"${value}" is no --effort of this model. Choose ${all.join(', ')}.`
        : 'This model has no --effort to choose.'
    )
  }
  return value || undefined
}
export const known: Record<Program, Choice[]> = {
  claude: [
    'claude-haiku-5-5',
    'claude-sonnet-5-6',
    'claude-opus-5-6',
    'claude-fable-5-2',
    'claude-opus-4-7'
  ].map((id) => ({ id, label: modelLabel(id) })),
  codex: ['gpt-5.4', 'gpt-5.4-mini', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'].map((id) => ({
    id,
    label: modelLabel(id)
  }))
}

export function modelError(agent: Program, id: string, choices: Choice[]) {
  if (!id || choices.some((c) => c.id === id)) {
    return ''
  }
  const pattern =
    agent === 'claude'
      ? /^claude-(?:haiku|opus|sonnet|fable)-(?:\d{1,2}-){0,2}\d{1,2}(?:-\d{8})?(?:\[1m\])?$/
      : /^(?:gpt-\d+(?:\.\d+)?|o\d+)(?:-[a-z0-9]+)*$/
  if (id.length > 96 || !pattern.test(id)) {
    return `Enter a valid ${agent === 'claude' ? 'Claude' : 'Codex'} model ID.`
  }
  if (choices.length && !choices.some((c) => c.id === id.replace(/-\d{8}$/, ''))) {
    return 'This program did not list that model. Choose a model from the list.'
  }
  return ''
}

export function modelLabel(id: string) {
  return shortModel(id) || 'Default'
}

/** What the next chat starts with: the choice of this one. */
export const choiceOf = (n?: Chat): View['preference'] =>
  n && { agent: n.agent, model: n.model, exact: n.exact, effort: n.effort }

export function startModel(
  { agent, model, exact }: Pick<Command, 'agent' | 'model' | 'exact'>,
  preset?: Preset
) {
  if (model !== undefined) {
    return { model: model.trim(), exact }
  }
  const own = preset?.agent === agent ? preset : undefined
  return { model: own?.model ?? '', exact: own?.exact }
}

/** What an agent's command names, or the setting for that program. */
export function namedModel(
  arg: (name: string, required: false) => string,
  agent: Program,
  preset?: Preset
) {
  const model = arg('model', false)
  return startModel(
    { agent, model: model || undefined, exact: arg('exact', false) === 'yes' || undefined },
    preset
  )
}
