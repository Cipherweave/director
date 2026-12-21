import { describe, expect, it } from 'vitest'
import { sectionTitle, visibleSections } from './sections'

const director = { id: 'd', name: 'Director', parent: null }
const clock = { id: 'm', name: 'Clock work', parent: 'd' }
const owners = [director, clock]
const item = (id: string, filed?: boolean) => ({ id, filed })

describe('sections below Done', () => {
  it('names a Director section by its subject, never by the Director', () => {
    const areas = ['Prices', 'Layout', 'Copy'].map((name, i) => ({
      id: `a${i}`,
      name,
      manager: 'd',
      checks: [item(`c${i}`)]
    }))
    expect(visibleSections(areas, owners).map((s) => s.title)).toEqual(['Prices', 'Layout', 'Copy'])
  })
  it('shows no row for a subject whose items are all filed as done, or that is empty', () => {
    const areas = [
      { id: 'a1', name: 'Subject 1', manager: 'd', checks: [] },
      { id: 'a2', name: 'Subject 2', manager: 'd', checks: [item('x', true)] },
      { id: 'a3', name: 'Subject 3', manager: 'd', checks: [item('y', true), item('z')] },
      { id: 'a4', name: 'Gone', manager: 'removed', checks: [item('w', true)] }
    ]
    const rows = visibleSections(areas, owners)
    expect(rows.map((r) => r.title)).toEqual(['Subject 3'])
    expect(rows[0].open.map((c) => c.id)).toEqual(['z'])
  })
  it('shows no empty row for a manager that has finished', () => {
    const empty = [{ id: 'a', name: 'Clock work', manager: 'm', checks: [] }]
    expect(visibleSections(empty, owners, [director])).toHaveLength(0)
  })
  it('follows a renamed manager for its only section, and keeps names when it has several', () => {
    const one = [{ id: 'a', name: 'Old name', manager: 'm', checks: [item('1')] }]
    expect(sectionTitle(one[0], one, owners)).toBe('Clock work')
    const two = [...one, { id: 'b', name: 'Charts', manager: 'm', checks: [item('2')] }]
    expect(sectionTitle(two[1], two, owners)).toBe('Charts')
  })
  it('keeps a started manager with nothing yet, and falls back to the owner for an unnamed section', () => {
    const fresh = [{ id: 'a', name: 'Clock work', manager: 'm', checks: [] }]
    expect(visibleSections(fresh, owners)).toHaveLength(1)
    const unnamed = { id: 'b', name: ' ', manager: 'd', checks: [item('3')] }
    expect(sectionTitle(unnamed, [unnamed], owners)).toBe('Director')
  })
})
