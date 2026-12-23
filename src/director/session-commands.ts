// The `director` command a session may run: who is asking, and what each operation does.
import { models } from './catalog'
import { projectRoom } from './capacity'
import { measure } from './usage'
import { setHold } from './go-hold'
import { step } from './activity'
import { flags, help } from './commands'
import { checklist, tellFailed } from './checklist'
import { selfSync } from './self-sync'
import { handIn } from './task'
import { recordNote, recordProgress } from './progress-note'
import { teamOf, turnDownOnly } from './preferences'
import { teamList, teamOne } from './team'
import type { Chat, View } from './shared'
import { attachChat } from './attach'
import type { provider } from './provider'
import type { workers } from './workers'

export function executor(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  probes: Set<string>,
  changing: (id: string) => boolean,
  team: () => ReturnType<typeof workers>,
  update: () => void,
  launch: (n: Chat, text: string, returning?: boolean) => void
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
    if (group === 'ping') {
      return view.board.run
    }
    if (group !== 'orchestration') {
      throw new Error('Use director orchestration.')
    }
    if (rest.includes('--force') && /-(start|attach)$/.test(op)) {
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
      tellFailed(view.board, actor, arg, result)
      selfSync(view.board)
      update()
      return result
    }
    if (op === 'manager-attach') {
      if (actor.parent) {
        throw new Error('Only the Director manages the team.')
      }
      const result = await attachChat(view, launch, arg('name'), arg('session'), false, false)
      update()
      return result
    }
    if (op === 'go-hold') {
      if (actor.parent) {
        throw new Error('Only the Director holds the go.')
      }
      const hold = setHold(view, Number(arg('minutes')))
      update()
      return hold
    }
    if (op === 'team-size') {
      if (actor.depth >= 2) {
        throw new Error('Only the Director and managers can change the team size.')
      }
      // Never the mode: Off would also drop the person's cap and the care for files.
      const said = (k: string) => (arg(k, false) ? Number(arg(k)) : undefined)
      const now = teamOf(view.settings)
      const next = turnDownOnly(now, { atMost: said('at-most'), keep: said('keep') })
      if (view.settings) {
        // All tabs read this one object.
        Object.assign(view.settings, { atMost: next.atMost, keep: next.keep })
      }
      update()
      return {
        ...next,
        note: 'An agent can only turn it down. The person turns it up in Settings.'
      }
    }
    if (op === 'task-update') {
      actor.line = step(arg('note'))
      recordNote(actor, arg('note'))
      update()
      return { updated: true }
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
      selfSync(view.board)
      update()
      return result
    }
    return team().route(actor, op, arg)
  }
}
