import { join } from 'node:path'
import { bin, cli, portable, providerPath, windows } from './runtime'

function server(folder: string) {
  const command = !portable
    ? join(bin, 'shell-host')
    : windows && folder.startsWith('/')
      ? providerPath(folder, join(bin, 'ubuntu/director'))
      : cli
  return { command, args: ['--director-mcp'] }
}

export function claudeMcpConfig(folder: string) {
  return [
    '--mcp-config',
    JSON.stringify({ mcpServers: { director_session: server(folder) } }),
    '--allowedTools',
    'mcp__director_session__orchestration'
  ]
}

export function codexMcpConfig(folder: string) {
  const { command } = server(folder)
  const env = ['DIRECTOR_CALLER', 'DIRECTOR_SOCKET', 'DIRECTOR_WINDOWS', 'DIRECTOR_RELAY', 'WSLENV']
  return [
    '-c',
    `mcp_servers.director_session={command=${JSON.stringify(command)},args=["--director-mcp"],env_vars=${JSON.stringify(env)},enabled_tools=["orchestration"],tools={orchestration={approval_mode="approve"}}}`
  ]
}
