// An existing chat becomes a manager under the Director: its own session and its history,
// nothing sent to it. Detach makes it a tab of its own again.
import { answersTo } from '../shared/agent-map/names'
import { randomUUID } from 'node:crypto'
import { attachManager } from '../shared/agent-map/layers'
import { checkStart } from './capacity'
import { makeChat } from './workers'
import type { Chat, View } from './shared'

let tabs: () => View[] = () => []
/** The window tells which tabs exist, so one session is never open twice. */
export function watchTabs(all: () => View[]) {
  tabs = all
}
const ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Refuses with a plain reason, else the name and session id to use. */
export function attachable(view: View, others: View[], name = '', session = '') {
  const id = session.trim().toLowerCase()
  const title = name.trim()
  const director = view.board.nodes[0]
  if (!director || director.archived || director.closing) {
    throw new Error('Start a Director first.')
  }
  // Words from "You" are the person's own.
  if (!title || /[\r\n\u2028\u2029]|^you$/i.test(title)) {
    throw new Error('Enter a name for the manager.')
  }
  // The same rule as "Continue Claude in this folder".
  if (!ID.test(id) || !view.folder || !view.available.includes('claude')) {
    throw new Error('Choose the original folder and enter a Claude session ID.')
  }
  const open = [view, ...others].some((v) =>
    v.board.nodes.some((n) => !n.archived && same(n.conversation ?? '', id))
  )
  if (open) {
    throw new Error('This session is already open.')
  }
  if (
    view.board.nodes.some((n) => !n.archived && !n.observed && !n.helper && answersTo(n, title))
  ) {
    throw new Error('Choose another name or message the existing Manager.')
  }
  return { id, title, director }
}

export async function attachChat(
  view: View,
  launch: (n: Chat, text: string, returning?: boolean) => void,
  name?: string,
  session?: string,
  force = false,
  /** The person's own click; an agent's wish needs room like any other start. */
  manual = true
) {
  attachable(view, tabs(), name, session)
  const admitted = await checkStart(view.settings?.force || force, manual, {
    agent: 'claude',
    project: view.folder,
    side: view.wsl ? 'ubuntu' : undefined
  })
  const { id, title, director } = attachable(view, tabs(), name, session)
  const node = makeChat(title, 'claude', '', director)
  node.slot = admitted?.slot
  node.startSide = admitted?.side
  node.folder = director.folder || view.folder
  node.interactive = true
  node.kept = true
  node.attached = true
  node.conversation = id
  // Opened again with its own id and not a word typed: its history is its own.
  launch(node, '', true)
  view.board.nodes.push(node)
  if (!attachManager(view.board.areas, view.board.nodes, node)) {
    view.board.areas.push({ id: randomUUID(), manager: node.id, name: node.name, checks: [] })
  }
  return { manager: node.id, session: id }
}

/** Takes a manager off the map and gives back its session id, to open as a tab of its own. */
export function detachChat(view: View, n: Chat | undefined, close: (n: Chat) => void) {
  if (!n?.kept || !n.parent || n.archived || !n.conversation || n.agent !== 'claude') {
    throw new Error('Only a manager with a Claude session can become a tab.')
  }
  if (n.state === 'Working' || n.question) {
    throw new Error('It is working. Detach it when this turn ends.')
  }
  if (view.board.nodes.some((c) => c.parent === n.id && !c.archived && c.state === 'Working')) {
    throw new Error('Its helpers are still working. Detach it when they finish.')
  }
  const session = n.conversation
  for (const c of view.board.nodes) {
    if (c.parent === n.id && !c.archived) {
      close(c)
      c.archived = true
    }
  }
  close(n)
  n.archived = true
  n.conversation = undefined
  // Its checklist section stays if it holds anything; an empty one goes with it.
  view.board.areas = view.board.areas.filter((a) => a.manager !== n.id || a.checks.length > 0)
  for (const a of view.board.areas) {
    if (a.manager === n.id) {
      a.manager = undefined
    }
  }
  return session
}
