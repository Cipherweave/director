// Taking a manager off the map, with every helper it has.
import type { provider } from './provider'
import { add, type Chat, type View } from './shared'

export function remover(
  view: View,
  clients: Map<string, ReturnType<typeof provider>>,
  {
    update,
    close,
    changing,
    announce,
    crew,
    count
  }: {
    update: () => void
    close: (n: Chat) => void
    changing: (id: string) => boolean
    announce: (text: string) => void
    crew: (manager: Chat) => Chat[]
    count: (manager: Chat) => number
  }
) {
  return async function remove(manager: Chat, force = false) {
    if (!manager.kept || manager.archived || (manager.closing && !force)) {
      throw new Error('Select an always on Manager.')
    }
    const group = [...crew(manager), manager]
    if (!force && group.some((n) => changing(n.id))) {
      throw new Error('Wait for Reload to finish.')
    }
    const total = count(manager)
    for (const n of group) {
      n.closing = true
    }
    manager.line = `Stopping ${total} background task${total === 1 ? '' : 's'}`
    update()
    const stop = async (n: Chat) => {
      const client = clients.get(n.id)
      // A stuck program is ended by force: its row must never stay because it does not answer.
      if (client && !(await client.finish()) && !force) {
        throw new Error(`Could not verify that ${n.name} stopped. Manager kept.`)
      }
      close(n)
      n.tasks = 0
      n.state = 'Stopped'
    }
    try {
      for (const helper of group.slice(0, -1)) {
        await stop(helper)
      }
      manager.wake = undefined
      await stop(manager)
    } catch {
      for (const n of group) {
        n.closing = false
      }
      manager.line = 'Could not confirm that the Manager stopped.'
      add(manager, manager.line, 'Director app')
      update()
      throw new Error(manager.line)
    }
    for (const n of group) {
      n.retired = true
    }
    update()
    await new Promise((resolve) => setTimeout(resolve, 580))
    for (const n of group) {
      Object.assign(n, {
        archived: true,
        closing: false,
        retired: false,
        kept: false,
        removed: true
      })
    }
    view.board.areas = view.board.areas.filter(
      (area) => area.manager !== manager.id || area.checks.length
    )
    for (const area of view.board.areas) {
      if (area.manager === manager.id) {
        area.manager = undefined
      }
    }
    announce(`${manager.name} removed.`)
    update()
    return { removed: manager.id }
  }
}
