import { expect, it } from 'vitest'
import { helpFlags } from './native-launch'
import { options } from './program-options'
import type { Chat } from './shared'

// Lines of `claude --help` (Claude Code 2.1). Native Windows reads this to learn which options
// the installed Claude takes; an option it misses is left out of every Claude launch.
const help = `Usage: claude [options] [command] [prompt]

Options:
  -n, --name <name>  Set a display name for this session
  --allowedTools, --allowed-tools <tools...>  Comma or space-separated list of tool names to allow
  --effort <level>                            Effort level for the current session
  -h, --help                                  Display help for command
  --mcp-config <configs...>                   Load MCP servers from JSON files or strings
  --model <model>                             Model for the current session
  -r, --resume [value]                        Resume a conversation by session ID
  --session-id <uuid>                         Use a specific session ID for the conversation
  --settings <file-or-json>                   Path to a settings JSON file or a JSON string`

it('reads every option Director gives Claude, camel case included', () => {
  const flags = helpFlags(help)
  const passed = options(
    { agent: 'claude', name: 'Prices', depth: 0, model: 'sonnet', effort: 'medium' } as Chat,
    'id',
    '/demo'
  ).filter((arg) => arg.startsWith('--'))
  expect(passed).toContain('--allowedTools')
  for (const flag of passed) {
    expect(flags?.has(flag), flag).toBe(true)
  }
})

it('reads nothing from output that is not help', () => {
  expect(helpFlags('command not found')).toBeUndefined()
})
