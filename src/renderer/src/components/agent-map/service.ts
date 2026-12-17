import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { openOrchestrationWorker } from '@/lib/open-orchestration-worker'
import { openNativeChatSubagent } from '@/components/native-chat/subagents/native-chat-open-subagent'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import { startStructuredAgentLaunch } from '@/lib/agent-session/launch/structured-agent-session-launch'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentBoard, AgentNode } from '../../../../shared/agent-map/types'
import { directorPrompt, type defaultRoles } from '../../../../shared/agent-map/roles'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

export type Pin = { run: string; target: RuntimeClientTarget }
export function readPin(): Pin | null {
  const raw = localStorage.getItem('agentMap.pin')
  if (!raw) {
    return null
  }
  try {
    const parsed: Pin = JSON.parse(raw)
    if (
      typeof parsed.run === 'string' &&
      (parsed.target.kind === 'local' ||
        (parsed.target.kind === 'environment' && typeof parsed.target.environmentId === 'string'))
    ) {
      return parsed
    }
  } catch {
    return null
  }
  return null
}
export async function launchDirector(
  workspace: string,
  agent: TuiAgent,
  model: string | undefined,
  goal: string,
  roles: typeof defaultRoles,
  onBound: (pin: Pin) => void
) {
  const gate = Promise.withResolvers<boolean>()
  const launch = startStructuredAgentLaunch(workspace, agent, {
    requestId: createNonSecureContextUuid(),
    activate: true,
    createAfter: gate.promise,
    prompt: directorPrompt(goal, roles.director),
    promptDelivery: 'auto-submit',
    launchOptions: model ? { model } : undefined
  })
  const target = structuredAgentSessionTargetForHost(launch.executionHostId)
  try {
    if (!target) {
      throw new Error('This workspace needs a chat host.')
    }
    const run = await callRuntimeRpc<string>(
      target,
      'orchestration.agentMapStart',
      {
        workspace,
        session: launch.sessionId,
        agent,
        model: model ?? 'Default',
        goal,
        managerPrompt: roles.manager
      },
      { orchestrationRequestId: createNonSecureContextUuid() }
    )
    onBound({ target, run })
    gate.resolve(true)
  } catch (e) {
    gate.resolve(false)
    void launch.launchResult.catch(() => undefined)
    throw e
  }
  await launch.launchResult
  const sent = await launch.promptDeliveryResult
  if (!sent?.delivered) {
    throw new Error('Check the Director chat. Delivery of the goal is unconfirmed.')
  }
}
export function readMap(pin: Pin) {
  return callRuntimeRpc<AgentBoard>(
    pin.target,
    'orchestration.agentMap',
    { run: pin.run },
    { background: true }
  )
}
export async function releaseNode(pin: Pin, n: AgentNode) {
  const receipt = await callRuntimeRpc<{ state: string; reason?: string }>(
    pin.target,
    'orchestration.workerRelease',
    { dispatch: n.id },
    { orchestrationRequestId: createNonSecureContextUuid() }
  )
  return (
    receipt.state === 'released' ||
    receipt.state === 'already_released' ||
    receipt.reason === 'no_owned_resource'
  )
}
export function openNode(pin: Pin, n: AgentNode) {
  const pane = n.session ? chatPaneKey(n.session) : n.pane
  openOrchestrationWorker(
    {
      dispatchId: n.id.split(':helper:')[0],
      title: n.name,
      worktreeId: n.workspace ?? null,
      chatSessionId: n.session ?? null,
      host: n.remote ? 'remote' : 'local',
      hostEnvironmentId: n.remote
    },
    pin.target
  )
  if (pane) {
    openNativeChatSubagent(pane, n.helper ?? null, Boolean(n.helper))
  }
}
