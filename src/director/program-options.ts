import type { Chat } from './shared'
import { claudeContextEnabled } from './signals'
export function options(node: Chat, id: string, resume?: string) {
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
    return [
      ...model,
      ...(node.effort ? ['--effort', node.effort] : []),
      ...(resume ? ['--resume', resume] : ['--session-id', id]),
      '--settings',
      JSON.stringify({
        hooks,
        ...(claudeContextEnabled() ? { statusLine: { type: 'command', command } } : {})
      })
    ]
  }
  return [
    ...model,
    ...(node.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(node.effort)}`] : []),
    ...names.flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${command}"}]}]`]),
    ...(resume ? ['resume', resume] : [])
  ]
}
