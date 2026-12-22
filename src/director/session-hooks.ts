import type { Chat } from './shared'
import type { Turns } from './hooks'
import { register, remember } from './program-events'
import { hookFile, nativeInfo } from './native-launch'
import { windows } from './runtime'
import { handing } from './hand-in'
import { childSession, programObserver } from './program-observe'
import type { Event } from './frame'
import { launchModel } from '../shared/agent-map/newest-model'
import { subagentRoom } from './subagent-room'

const names = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SubagentStart',
  'SubagentStop',
  'Stop'
]
const command = 'director --director-hook'

// Stream sessions use hooks for context and queued messages without a terminal.
function contextArgs(node: Chat, folder: string) {
  if (node.agent === 'codex') {
    // PostToolUseFailure is Claude's alone: Codex has no such signal.
    return names
      .filter((k) => k !== 'PostToolUseFailure')
      .flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${command}"}]}]`])
  }
  const native = windows && !folder.startsWith('/')
  const flags = native && nativeInfo('claude')?.flags
  if (flags && !flags.has('--settings')) {
    return []
  }
  const hooks = Object.fromEntries(
    names.map((k) => [k, [{ hooks: [{ type: 'command', command }] }]])
  )
  const settings = JSON.stringify({ hooks })
  return ['--settings', native ? hookFile(settings, false, true) : settings]
}

export function sessionArgs(
  node: Chat,
  folder: string,
  resume: string | undefined,
  context: boolean
) {
  const hooks = context ? contextArgs(node, folder) : []
  return node.agent === 'claude'
    ? [
        '-p',
        ...hooks,
        ...(resume ? ['--resume', resume] : []),
        '--verbose',
        '--include-partial-messages',
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--permission-prompt-tool',
        'stdio',
        ...(node.model ? ['--model', launchModel(node)] : []),
        ...(node.effort ? ['--effort', node.effort] : [])
      ]
    : ['app-server', '--listen', 'stdio://', ...hooks]
}

export function sessionHooks(
  token: string,
  node: Chat,
  turns?: Turns,
  current = () => node.conversation,
  delivery?: { folder: string; changed: () => void; receive?: (e: Event) => void; role?: string }
) {
  if (!turns) {
    return
  }
  const handed = delivery && handing(node, delivery.folder, () => {}, delivery.changed)
  let closed = false
  const subRoom = subagentRoom(node, delivery?.folder ?? node.folder ?? '', () =>
    turns.settings?.()
  )
  const observer = delivery?.receive
    ? programObserver(node, delivery.folder, delivery.receive, () => closed)
    : undefined
  const unregister = register(token, async (f) => {
    const conversation = current()
    const child = childSession(node.agent, conversation ?? '', f)
    if (conversation && f.session_id !== conversation && !child) {
      return
    }
    if (!remember(node, f)) {
      return subRoom.duplicate(f)
    }
    if (f.hook_event_name === 'SessionStart') {
      // A new or resumed chat already has its guide; compaction summed it up.
      return !child && f.source === 'compact' ? delivery?.role : undefined
    }
    turns.note?.(f)
    const word = f.hook_event_name === 'PreToolUse' ? await turns.edit?.(f) : undefined
    if (word && typeof word !== 'string') {
      return word
    }
    const room = await subRoom.hook(f)
    if (room && 'deny' in room) {
      return room
    }
    await observer?.hook(f)
    if (f.hook_event_name === 'PreToolUse') {
      return room ?? word
    }
    if (child || f.agent_id) {
      return
    }
    if (f.hook_event_name === 'UserPromptSubmit') {
      await handed?.settle(f)
      if (node.reloading && f.prompt != null) {
        delivery?.receive?.({ received: f.prompt })
      }
      return turns.start(f)
    }
    if (f.hook_event_name === 'Stop') {
      await handed?.settle(f)
      return
    }
    if (f.hook_event_name.startsWith('PostToolUse')) {
      return [handed?.step(), turns.step(f)].filter(Boolean).join('\n\n') || undefined
    }
  })
  return () => {
    closed = true
    subRoom.close()
    observer?.stop()
    unregister()
  }
}
