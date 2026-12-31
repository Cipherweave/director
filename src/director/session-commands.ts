// The `director` command a session may run: who is asking, and what each operation does.
import { models } from './catalog'
import { projectRoom } from './capacity'
import { measure } from './usage'
import { flags, help } from './commands'
import { finishHook } from './manager-finish'
import { checklistContext } from './checklist-context'
import { checklist } from './checklist'
import { readChecklistMessages } from './checklist-transcript'
import { handIn } from './task'
import { recordProgress } from './progress-note'
import { teamList, teamOne } from './team'
import type { Chat, View } from './shared'
import type { provider } from './provider'
import type { workers } from './workers'

export function executor(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  probes: Set<string>,
  changing: (id: string) => boolean,
  team: () => ReturnType<typeof workers>,
  update: () => void
) {
  const find = (id: string): Chat | undefined => view.board.nodes.find((n) => n.id === id)
  return async function execute(args: string[], token?: string): Promise<unknown> {
    const [group, op, ...rest] = args
    if (group === 'ping' && token && probes.delete(token)) {
      return view.board.run
    }
    const pair = token && [...clients].find(([, client]) => client.token === token)
    const actor = pair && find(pair[0])
    if (!actor || actor.archived || actor.closing || changing(actor.id)) {
      throw new Error('This command requires a live Director session.')
    }
    if (group === '--director-hook' && rest[0] === 'finish') {
      const input = JSON.parse(op)
      if (
        input?.hook_event_name !== 'Stop' ||
        !!input.turn_id !== (actor.agent === 'codex') ||
        (actor.conversation && input.session_id !== actor.conversation)
      ) {
        return
      }
      await readChecklistMessages(view.board, actor, view.folder, input)
      const reason = finishHook(view.board, actor, input)
      update()
      return reason
    }
    if (group === '--director-hook' && rest[0] === 'rows') {
      let input
      try {
        input = JSON.parse(op)
      } catch {
        return
      }
      if (
        !['UserPromptSubmit', 'PostToolUse'].includes(input?.hook_event_name) ||
        !!input.turn_id !== (actor.agent === 'codex') ||
        (actor.conversation && input.session_id && input.session_id !== actor.conversation)
      )
        return
      const next = actor.checklistInbox?.next
      await readChecklistMessages(view.board, actor, view.folder, input)
      const note = checklistContext(view.board, actor, op)
      if (actor.checklistInbox?.next !== next || (note && actor.checklistInbox?.pending.length))
        update()
      return note
    }
    if (group === 'ping') {
      return view.board.run
    }
    if (group !== 'orchestration') {
      throw new Error('Use director orchestration.')
    }
    if (op === 'team-size' || op === 'manager-attach' || op === 'task-update') {
      throw new Error(`${op} has been removed.`)
    }
    if (rest.includes('--force') && op.endsWith('-start')) {
      throw new Error('Only the app window can override capacity.')
    }
    if (op === 'models') {
      return models(view)
    }
    if (op === 'resources' || op === 'help') {
      return op === 'help' ? help : projectRoom(view, await measure())
    }
    const arg = flags(rest)
    if (op === 'checklist') {
      const result = checklist(view.board, actor, arg)
      update()
      return result
    }
    if (op === 'team') {
      const name = arg('id', false) || arg('name', false)
      return name ? teamOne(view.board, actor, name, view.folder) : teamList(view.board, actor)
    }
    if (op === 'worker-done') {
      const report = arg('result')
      const build = arg('in', false)
      const proof = arg('proof', false)
      const result = handIn(actor, report, build || proof ? { build, proof } : undefined)
      recordProgress(actor, { done: report, blocker: null })
      team().handed(actor, report)
      update()
      return result
    }
    return team().route(actor, op, arg)
  }
}
