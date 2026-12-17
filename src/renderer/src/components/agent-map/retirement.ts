import type { AgentBoard, AgentNode } from '../../../../shared/agent-map/types'
import { structuredAgentSessionDraftScopeKey } from '../native-chat/drafts/native-chat-draft-scope'

export function viewing(n: AgentNode, selected: string) {
  if (n.id === selected || selected.startsWith(`${n.id}:helper:`)) {
    return true
  }
  if (!n.session) {
    return false
  }
  const key = structuredAgentSessionDraftScopeKey(n.session)
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-native-chat-composer-scope]')
  ).some((el) => el.dataset.nativeChatComposerScope === key && el.getClientRects().length > 0)
}
export function finished(board: AgentBoard, n: AgentNode, selected: string, now: number) {
  if (
    !n.parent ||
    !n.end ||
    n.state !== 'Done' ||
    n.helper ||
    n.retired ||
    n.archived ||
    viewing(n, selected) ||
    n.question
  ) {
    return false
  }
  if (board.nodes.some((c) => c.parent === n.id && !c.archived)) {
    return false
  }
  const checks = board.areas.flatMap((a) =>
    a.checks.filter((c) => a.manager === n.id || c.assignee === n.id)
  )
  return (
    now - n.end >= 60000 &&
    checks.every((c) => c.state === 'done' && now - (c.completed ?? n.end ?? now) >= 60000)
  )
}
