import { called } from './names'

/** The checklist sections below Done: what each is called and which ones show at all. */
type Owner = { id: string; name: string; label?: string; parent?: string | null }
type Section<C> = {
  id: string
  name: string
  manager?: string
  checks: C[]
}

/** A manager's only section is named after the manager; the Director's sections keep their own subject names. */
export function sectionTitle(
  area: { name: string; manager?: string },
  siblings: { manager?: string }[],
  owners: Owner[]
): string {
  const owner = area.manager ? owners.find((n) => n.id === area.manager) : undefined
  const own = area.name.trim()
  if (!owner) {
    return own
  }
  const alone = siblings.filter((a) => a.manager === owner.id).length === 1
  return (owner.parent && alone) || !own ? called(owner) || own : own
}

/**
 * The sections that have something to show: an open item, or a manager still at work with nothing
 * filed yet. A subject whose items are all done is listed inside Done only.
 */
export function visibleSections<C extends { filed?: unknown }, A extends Section<C>>(
  areas: A[],
  owners: Owner[],
  live: Owner[] = owners
): { area: A; title: string; open: C[] }[] {
  return areas.flatMap((area) => {
    const open = area.checks.filter((c) => !c.filed)
    const manager = live.find((n) => n.id === area.manager)
    const waiting = !!manager?.parent && !area.checks.length
    return open.length || waiting ? [{ area, title: sectionTitle(area, areas, owners), open }] : []
  })
}
