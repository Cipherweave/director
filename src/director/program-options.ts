import type { Chat } from './shared'
import { claudeContextEnabled } from './signals'
import { hookFile, nativeInfo } from './native-launch'
import { windows } from './runtime'

export function options(node: Chat, id: string, folder: string, resume?: string) {
  node.mapUnavailable = undefined
  const names = [
    'SessionStart',
    'SubagentStart',
    'SubagentStop',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PermissionRequest',
    'Stop'
  ]
  const model = node.model ? ['--model', node.model] : []
  const command = 'director --director-hook'
  if (node.agent === 'claude') {
    const hooks = Object.fromEntries(
      [...names, 'Notification', 'PostToolUseFailure'].map((k) => [
        k,
        [{ hooks: [{ type: 'command', command }] }]
      ])
    )
    const native = windows && !folder.startsWith('/')
    const flags = native ? nativeInfo('claude')?.flags : undefined
    const has = (flag: string) => !flags || flags.has(flag)
    const args = [
      ...(has('--model') ? model : []),
      ...(node.effort && has('--effort') ? ['--effort', node.effort] : [])
    ]
    if (resume && has('--resume')) {
      args.push('--resume', resume)
    }
    if (
      !has('--settings') ||
      !has(resume ? '--resume' : '--session-id') ||
      (node.model && !has('--model')) ||
      (node.effort && !has('--effort'))
    ) {
      node.mapUnavailable = true
      return args
    }
    if (!resume) {
      args.push('--session-id', id)
    }
    const context = claudeContextEnabled()
    const settings = JSON.stringify({
      hooks,
      ...(context ? { statusLine: { type: 'command', command } } : {})
    })
    return [...args, '--settings', native ? hookFile(settings, context) : settings]
  }
  return [
    ...model,
    ...(node.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(node.effort)}`] : []),
    ...names.flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${command}"}]}]`]),
    ...(resume ? ['resume', resume] : [])
  ]
}
