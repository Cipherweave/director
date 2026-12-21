import type { Program } from './shared'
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
export const known: Record<Program, Choice[]> = {
  claude: [
    'claude-haiku-5-5',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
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
