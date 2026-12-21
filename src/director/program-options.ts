import type { Chat } from './shared'
import { claudeContextEnabled } from './signals'
import { hookFile, nativeInfo } from './native-launch'
import { windows } from './runtime'
import { codexReviewArgs } from './codex-review'
import { claudeMcpConfig, codexMcpConfig } from './director-mcp'
import { showsMessages } from './message-display'

/** The program a model belongs to, so that naming the model is enough. */
export function programOf(model: string): Chat['agent'] | undefined {
  if (/^(?:gpt|codex|o\d)/i.test(model)) {
    return 'codex'
  }
  return /^(?:claude|opus|sonnet|haiku|fable)/i.test(model) ? 'claude' : undefined
}

export function options(
  node: Chat,
  id: string,
  folder: string,
  resume?: string,
  autoReview = true
) {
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
    const hooks: Record<string, unknown> = Object.fromEntries(
      [...names, 'StopFailure', 'Notification', 'PostToolUseFailure'].map((k) => [
        k,
        [{ hooks: [{ type: 'command', command }] }]
      ])
    )
    if (showsMessages(folder)) {
      // Its own short way through the helper: the terminal shows a line only after this ran.
      const display = { type: 'command', command: `${command} display`, timeout: 2 }
      hooks.MessageDisplay = [{ hooks: [display] }]
    }
    const native = windows && !folder.startsWith('/')
    const flags = native ? nativeInfo('claude')?.flags : undefined
    const has = (flag: string) => !flags || flags.has(flag)
    const args = [
      ...(has('--mcp-config') && has('--allowedTools') ? claudeMcpConfig(folder) : []),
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
    const context = claudeContextEnabled(folder, !!windows && folder.startsWith('/'))
    const settings = JSON.stringify({
      hooks,
      ...(context ? { statusLine: { type: 'command', command } } : {})
    })
    return [...args, '--settings', native ? hookFile(settings, context) : settings]
  }
  return [
    ...(resume ? ['resume', resume] : []),
    ...model,
    ...(node.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(node.effort)}`] : []),
    // Nobody sits at a helper's terminal to answer "Update available": the Director's own still asks.
    ...(node.depth ? ['-c', 'check_for_update_on_startup=false'] : []),
    ...names.flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${command}"}]}]`]),
    ...codexMcpConfig(folder),
    ...codexReviewArgs(autoReview)
  ]
}
