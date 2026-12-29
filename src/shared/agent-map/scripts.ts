import type { AgentNode } from './types'

type Parent = Pick<AgentNode, 'id' | 'parent'>

/** Keep the closest visible owner, even when an intermediate agent has left the map. */
function scriptOwners(agents: ReadonlySet<string>, ancestry: Parent[], fallback?: string) {
  const parents = new Map(ancestry.map((n) => [n.id, n.parent]))
  const owners = new Map<string, string | undefined>()
  return (parent: string | null) => {
    const path: string[] = []
    while (parent && !agents.has(parent) && !owners.has(parent)) {
      path.push(parent)
      owners.set(parent, fallback)
      parent = parents.get(parent) ?? null
    }
    const owner = parent && agents.has(parent) ? parent : (parent && owners.get(parent)) || fallback
    for (const id of path) owners.set(id, owner)
    return owner
  }
}

export function groupScripts(agents: AgentNode[], running: AgentNode[], ancestry: AgentNode[]) {
  const ids = new Set(agents.map((n) => n.id))
  const ownerOf = scriptOwners(ids, ancestry, agents[0]?.id)
  const scripts = new Map<string, AgentNode[]>()
  for (const n of running) {
    const owner = ownerOf(n.parent)
    if (!owner) continue
    const list = scripts.get(owner)
    if (list) list.push(n)
    else scripts.set(owner, [n])
  }
  return scripts
}

export function mapScripts(nodes: AgentNode[], ancestry: AgentNode[]) {
  const agents = nodes.filter(
    (n) => n.agent !== 'task' && n.agent !== 'more' && !n.closing && !n.retired && !n.archived
  )
  const running = ancestry.filter(
    (n) => n.agent === 'task' && n.state === 'Working' && !n.retired && !n.archived && !n.closing
  )
  return groupScripts(agents, running, ancestry)
}
