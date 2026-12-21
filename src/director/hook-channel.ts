import type { OnDelivery } from './news'
import type { Hook } from './program-events'
export const DENY = Symbol('reload')
type HookResult = string | void | typeof DENY | { deny: string }
const channels = new Map<string, (f: Hook) => Promise<HookResult>>()
export function register(token: string, read: (f: Hook) => Promise<HookResult>) {
  let pending: Promise<HookResult> = Promise.resolve()
  channels.set(token, (frame) => {
    pending = pending.then(() => read(frame)).catch(() => undefined)
    return pending
  })
  return () => channels.delete(token)
}
export async function signal(token: string | undefined, raw: string, delivered?: OnDelivery) {
  const channel = token && channels.get(token)
  if (!channel) {
    throw new Error('Session ended.')
  }
  const frame = JSON.parse(raw)
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(frame.session_id)) {
    return
  }
  const note = await channel({ ...frame, delivered })
  if (note === DENY) {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Handover verification permits no actions.'
      }
    }
  }
  if (note) {
    return {
      hookSpecificOutput:
        typeof note === 'string'
          ? { hookEventName: frame.hook_event_name, additionalContext: note }
          : {
              hookEventName: frame.hook_event_name,
              permissionDecision: 'deny',
              permissionDecisionReason: note.deny
            }
    }
  }
}
