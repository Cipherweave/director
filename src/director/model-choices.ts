import type { Chat, Command, Program, View } from './shared'
import type { Preset } from './preferences'
import { shortModel } from '../shared/agent-map/layers'
import { familyModel, isOlder, movedUp, moveUp } from '../shared/agent-map/newest-model'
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

export function choicesMoveUp(view: Pick<View, 'preference' | 'settings'>) {
  const { director, manager, helper } = view.settings ?? {}
  for (const saved of [view.preference, director, manager, helper]) {
    moveUp(saved)
  }
}

/** While no program runs: every agent opens on the newest of its kind, and says so. */
export function saveMovesUp(view: View) {
  choicesMoveUp(view)
  for (const n of view.board.nodes) {
    if (!n.observed && !n.archived && !n.exact) {
      moveUp(n)
      if (n.reported?.model && n.agent === 'claude') {
        n.reported = { ...n.reported, model: movedUp(n.reported.model) }
      }
    }
  }
}

/** What an agent's own start command names, else the person's setting for that program. */
export function namedModel(
  arg: (name: string, required: false) => string,
  agent: Program,
  preset?: Preset
) {
  const own = preset?.agent === agent ? preset : undefined
  const model = arg('model', false)
  return model
    ? { model, exact: arg('exact', false) === 'yes' }
    : { model: own?.model ?? '', exact: own?.exact }
}

/**
 * The model of a new agent. An older version the person picked stays. One that an agent names by
 * habit moves up, and the agent is told.
 */
export function startModel(
  { action, agent, model, exact, chosen }: Command,
  manual: boolean,
  inherit?: Chat
): { model: string; exact?: boolean; moved?: { moved: string } } {
  const named = model?.trim()
  const id = (manual && model !== undefined ? named : named || inherit?.model) ?? ''
  if (
    action === 'manager' &&
    agent === 'claude' &&
    !manual &&
    !named &&
    !chosen &&
    /^claude-haiku-/i.test(id)
  ) {
    const sonnet = familyModel('sonnet')!
    return {
      model: sonnet,
      moved: {
        moved: `${shortModel(id)} was inherited for a manager, so this runs ${shortModel(sonnet)}. Name --model to choose a different one.`
      }
    }
  }
  const older = agent === 'claude' && isOlder(id)
  if (!older || (named ? manual || exact : inherit?.exact)) {
    return { model: id, exact: older || undefined }
  }
  return {
    model: movedUp(id),
    moved: {
      moved: `${shortModel(id)} is an older version, so this runs ${shortModel(movedUp(id))}. Add --exact yes to keep the older one.`
    }
  }
}

/** The person picked this older one now; it was not only sent along with a new effort. */
export function pickedExact(model?: string, n?: Chat) {
  const same = n && [n.model, n.reported?.model].includes(model)
  return (isOlder(model) && (same ? n.exact : true)) || undefined
}
