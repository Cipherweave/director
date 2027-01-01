import { addressOf } from '../shared/agent-map/names'
import type { Chat } from './shared'
import { claudeContextEnabled } from './signals'
import { hookFile, nativeInfo } from './native-launch'
import { windows } from './runtime'
import { codexReviewArgs } from './codex-review'
import { claudeMcpConfig, codexMcpConfig } from './director-mcp'
import { checklistManager } from './checklist-context'
import { showsMessages } from './message-display'

/** The program a model belongs to, so that naming the model is enough. */
export function programOf(model: string): Chat['agent'] | undefined {
  if (/^(?:gpt|codex|o\d)/i.test(model)) {
    return 'codex'
  }
  return /^(?:claude|opus|sonnet|haiku|fable)/i.test(model) ? 'claude' : undefined
}

/**
 * The name on the map is the name other agents write to: "A session answers to the name you set with"
 * --name (code.claude.com/docs/en/cross-session-messaging). Without it Claude names a chat after its
 * first words, those are alike for all helpers, and a message to one of three equal names is not sent.
 */
const named = (name?: string) => {
  const own = addressOf(name)
  return own && !own.startsWith('-') ? ['--name', own] : []
}

/**
 * A chat opened again with --resume connects to Remote Control by itself: "Claude Code reconnects to
 * the Remote Control session recorded in that conversation" (code.claude.com/docs/en/remote-control).
 * The new chat of a reload has no such record, so it gets the flag, and only when the old one was on.
 */
const phone = (n: Chat, resume?: string) =>
  n.phone && n.reloading && !resume ? ['--remote-control', ...named(n.name).slice(1)] : []

/**
 * The new chat of a reload starts beside the old one. Under the same name Claude would refuse every
 * message to it ("2 agents are named ..."), and a report would be lost. So it waits under another name
 * and takes the right one, with Claude's own /rename, when the old chat gives way (handover.ts).
 */
const waiting = (n: Chat, resume?: string) =>
  n.reloading && !resume && addressOf(n.name) ? `${addressOf(n.name)} (reloading)` : n.name

/** The name a program that starts now will answer to. Codex and the app interface have none. */
export const startsAs = (n: Chat) =>
  n.interactive && n.agent === 'claude' ? addressOf(n.name) : undefined

export const HOOK = 'director --director-hook'
/**
 * A hook of Claude's that only looks. `async`: Claude Code does not wait for it and takes no answer
 * from it (code.claude.com/docs/en/hooks, "Run hooks in the background"). Codex has the same word,
 * but trusts a hook by its exact line: a new one would make it ask the person again.
 */
export const hookOf = (more = '') => [
  { hooks: [{ type: 'command', command: `${HOOK}${more}`, async: true }] }
]

export function claudeHooks(names: string[], node: Chat) {
  const manager = !!node.parent && checklistManager(node)
  const events = manager ? [...new Set([...names, 'Interrupt', 'StopFailure'])] : names
  return Object.fromEntries(
    events.map((event) => [
      event,
      manager && event === 'Stop'
        ? [...hookOf(), { hooks: [{ type: 'command', command: `${HOOK} finish`, timeout: 12 }] }]
        : checklistManager(node) && (event === 'UserPromptSubmit' || event === 'PostToolUse')
          ? [...hookOf(), { hooks: [{ type: 'command', command: `${HOOK} rows`, timeout: 3 }] }]
          : hookOf()
    ])
  )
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
  const model = node.model ? ['--model', node.model] : []
  if (node.agent === 'claude') {
    const hooks = claudeHooks([...names, 'StopFailure', 'Notification'], node)
    if (showsMessages(folder)) {
      hooks.MessageDisplay = hookOf(' display')
    }
    const native = windows && !folder.startsWith('/')
    const flags = native ? nativeInfo('claude')?.flags : undefined
    const has = (flag: string) => !flags || flags.has(flag)
    const args = [
      ...(has('--mcp-config') && has('--allowedTools') ? claudeMcpConfig(folder) : []),
      ...(has('--model') ? model : []),
      ...(node.effort && has('--effort') ? ['--effort', node.effort] : []),
      ...(has('--name') ? named(waiting(node, resume)) : []),
      ...(has('--remote-control') ? phone(node, resume) : [])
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
      ...(context ? { statusLine: { type: 'command', command: HOOK } } : {})
    })
    return [
      ...args,
      '--settings',
      native
        ? hookFile(settings, context, false, checklistManager(node) ? node.id : undefined)
        : settings
    ]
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
      .flatMap((k) => ['-c', `hooks.${k}=[{hooks=[{type="command",command="${HOOK}"}]}]`]),
    ...codexMcpConfig(folder),
    ...codexReviewArgs(autoReview)
  ]
}
