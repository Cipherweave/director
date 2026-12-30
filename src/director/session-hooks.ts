import { finishActivity } from './manager-finish'
import type { Chat, View } from './shared'
import { register, remember } from './program-events'
import { hookFile, nativeInfo } from './native-launch'
import { claudeHooks, HOOK } from './program-options'
import { checklistManager } from './checklist-context'
import { windows } from './runtime'
import { childSession, programObserver } from './program-observe'
import type { Event } from './frame'
import { launchModel } from '../shared/agent-map/newest-model'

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

// Stream sessions tell the map their steps through hooks too. Nothing goes back.
function contextArgs(node: Chat, folder: string) {
  if (node.agent === 'codex') {
    // PostToolUseFailure is Claude's alone: Codex has no such signal.
    return names
      .filter((k) => k !== 'PostToolUseFailure')
      .flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${HOOK}"}]}]`])
  }
  const native = windows && !folder.startsWith('/')
  const flags = native && nativeInfo('claude')?.flags
  if (flags && !flags.has('--settings')) {
    return []
  }
  const hooks = claudeHooks(names, node)
  const settings = JSON.stringify({ hooks })
  return [
    '--settings',
    native
      ? hookFile(settings, false, true, checklistManager(node) ? node.id : undefined)
      : settings
  ]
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
  folder: string,
  settings: () => View['settings'],
  current: () => string | undefined,
  receive: (e: Event) => void
) {
  let closed = false
  const observer = programObserver(node, folder, receive, () => closed)
  const unregister = register(token, async (f) => {
    const conversation = current()
    const child = childSession(node.agent, conversation ?? '', f)
    if (conversation && f.session_id !== conversation && !child) {
      return
    }
    if (!f.agent_id) {
      finishActivity(node, f.hook_event_name, f.prompt)
    }
    if (f.hook_event_name === 'Interrupt') return
    if (!remember(node, f) || f.hook_event_name === 'SessionStart') {
      return
    }
    await observer.hook(f)
    if (f.hook_event_name === 'UserPromptSubmit' && !child && !f.agent_id) {
      if (node.reloading && f.prompt != null) {
        receive({ received: f.prompt })
      }
    }
  })
  return () => {
    closed = true
    observer.stop()
    unregister()
  }
}
