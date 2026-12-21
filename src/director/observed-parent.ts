import type { Chat } from './shared'

/** A start hook can identify the parent after the child's first step already made its row. */
export function observedParent(nodes: Chat[], child: Chat, parent?: Chat) {
  if (!parent || parent === child || child.parent === parent.id) {
    return
  }
  const descendants = nodes.filter((node) => observedWithin(nodes, node, child))
  if (descendants.includes(parent)) {
    return
  }
  const shift = parent.depth + 1 - child.depth
  child.parent = parent.id
  child.depth += shift
  for (const node of descendants) {
    node.depth += shift
  }
}

export function observedWithin(nodes: Chat[], child: Chat, parent: Chat) {
  for (let p = child.parent, i = 0; p && i < 16; i++) {
    if (p === parent.id) {
      return true
    }
    p = nodes.find((node) => node.id === p)?.parent ?? null
  }
  return false
}
