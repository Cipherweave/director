import type { Chat } from './shared'
import { dialog, idlePrompt, claudeFooter } from './usage-screen'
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
      JSON.stringify({ hooks })
    ]
  }
  return [
    ...model,
    ...(node.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(node.effort)}`] : []),
    ...names.flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${command}"}]}]`]),
    ...(resume ? ['resume', resume] : [])
  ]
}

export function prompt(screen: string, agent: Chat['agent'], afterTurn: boolean) {
  if (agent === 'claude' && afterTurn) {
    const lines = screen
      .trimEnd()
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
    const bottom = lines.slice(-4)
    return (
      !dialog(bottom.join('\n')) &&
      /^─{8,}$/.test(bottom[0]) &&
      /^❯(?:\u00a0[^\r\n]*)?$/.test(bottom[1]) &&
      /^─{8,}$/.test(bottom[2]) &&
      claudeFooter(bottom[3])
    )
  }
  if (dialog(screen)) {
    return false
  }
  if (agent === 'claude' && idlePrompt(screen)) {
    return true
  }
  const lines = screen
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  if (agent === 'codex') {
    const banner = lines.slice(0, -2)
    const known =
      (banner.length === 1 && /^OpenAI Codex \(v\d+\.\d+\.\d+\)$/.test(banner[0])) ||
      (banner.length === 5 &&
        /^╭─+╮$/.test(banner[0]) &&
        /^│\s+>_ OpenAI Codex \(v\d+\.\d+\.\d+\)\s+│$/.test(banner[1]) &&
        /^│\s+model:\s+[\w.-]+(?: \w+)?\s+\/model to change\s+│$/.test(banner[2]) &&
        /^│\s+directory:\s+(?:~|\/|[a-z]:[\\/])[^│]*│$/i.test(banner[3]) &&
        /^╰─+╯$/.test(banner[4]))
    return (
      (afterTurn || known) &&
      /^›$/.test(lines.at(-2) ?? '') &&
      /^(?:\? for shortcuts|[\d.]+% context left)$/.test(lines.at(-1) ?? '') &&
      lines.filter((x) => x.includes('›')).length === 1
    )
  }
  return (
    afterTurn &&
    /^─{8,}$/.test(lines.at(-4) ?? '') &&
    lines.at(-3) === '❯' &&
    /^─{8,}$/.test(lines.at(-2) ?? '') &&
    lines.at(-1) === '? for shortcuts'
  )
}
