import type { Chat } from './shared'
export function servers(data: unknown) {
  const rows = new Map<string, string>()
  for (const item of Array.isArray(data) ? data : []) {
    if (typeof item?.name !== 'string' || !item.name.trim()) {
      continue
    }
    const status = String(item.status).toLowerCase()
    rows.set(
      item.name.slice(0, 128),
      ['connected', 'ready'].includes(status)
        ? 'Connected'
        : status === 'disabled'
          ? 'Disabled'
          : status === 'needs-auth'
            ? 'Sign in required'
            : ['starting', 'pending'].includes(status)
              ? 'Connecting'
              : 'Not connected'
    )
  }
  return Array.from(rows, ([name, status]) => ({ name, status }))
}
export function statusText(node: Chat) {
  if (node.state === 'Starting' && node.startWait) return node.startWait
  return /^\s*\d+ MCP servers?\b/i.test(node.line ?? '')
    ? 'Ready'
    : node.line
        ?.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/(`+|\*\*|__|~~)/g, '')
        .replace(/^\s*(?:#+|[-*])\s+/gm, '')
        .replace(/\s+/g, ' ')
}

export function connected(
  f: { mcp_servers?: unknown },
  receive: (e: { connectors: ReturnType<typeof servers> }) => void
) {
  if (Array.isArray(f.mcp_servers)) {
    receive({ connectors: servers(f.mcp_servers) })
  }
}
