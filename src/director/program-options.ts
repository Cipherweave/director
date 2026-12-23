import { launchModel } from '../shared/agent-map/newest-model'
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
  autoReview?: boolean
) {
  node.mapUnavailable = undefined
  const names = [
    'SessionStart',
    'SubagentStart',
    'SubagentStop',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'PostToolUseFailure',
    'PermissionRequest',
    'Stop'
  ]
  const model = node.model ? ['--model', launchModel(node)] : []
  const command = 'director --director-hook'
  if (node.agent === 'claude') {
    const hooks: Record<string, unknown> = Object.fromEntries(
      [...names, 'StopFailure', 'Notification'].map((k) => [
        k,
        [{ hooks: [{ type: 'command', command }] }]
      ])
    )
    // One more command at the start and end of a turn, left waiting in the background: what it is
    // given wakes the idle chat (waiter.ts). Claude's own asyncRewake; nothing is typed.
    const waiting = {
      type: 'command',
      command: `${command} wait`,
      asyncRewake: true,
      timeout: 2592000
    }
    for (const k of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
      hooks[k] = [{ hooks: [{ type: 'command', command }, waiting] }]
    }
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
    // PostToolUseFailure is Claude's alone: Codex has no such signal and loads nothing for it.
    ...names
      .filter((k) => k !== 'PostToolUseFailure')
      .flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${command}"}]}]`]),
    ...codexMcpConfig(folder),
    ...codexReviewArgs(autoReview)
  ]
}
