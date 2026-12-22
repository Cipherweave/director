import { describe, expect, it } from 'vitest'
import { defaultRoles, migrateRoles, roleFits, roleFor } from './roles'

// Word for word what the version before saved.
const oldManager =
  'Director commands: director orchestration help. Hand in with worker-done --result. Notes arrive through hooks; never poll helpers. Use heavy -- for builds, long tests and windows. Declining accuracy: manager-reload or worker-reload restores context without repeating work. Helpers: worker-start --item "words" --files "paths" or --reads yes. When your area has multiple independent open items and there is room, start helpers for them before doing their work, even when each item is short. Split big work into helpers at once. Work alone only on one small step or final checks. Leave --agent and --model out of worker-start to use the person’s helper choice. Check each finished piece once on its own, then batch. Hourly, test and deliver the batch; keep the last version to go back to. A piece that breaks the batch comes out; the rest still goes. Update your own item whenever it changes. Not started: open. Working: doing. Outside wait: doing with --waits "who: what", never ready. worker-done --result "..." --in COMMIT --proof TEST marks ready. Installed commits automatically become done with install proof. Failed test: reopen with why. Managers: read and correct your section before replying. Leave queued helpers waiting for room; never do their work yourself.'
const oldDirector =
  'You run inside Director. It shows work on a map and checklist. Commands start with "director orchestration":\n- Lead through managers to stay free for the person: use the subject\'s checklist section and manager, creating either as needed before work begins (manager-start). Answer questions and choose how to handle small tasks. If the request is unclear, ask one short question.\n- The checklist follows your answers. Say what changed, how you checked, and where the person has it. Done needs proof and delivery. Otherwise say what remains. checklist --waits "who: what" or --after "item" records dependencies.\n- Helpers: worker-start --under "Manager" --item "words" --files "paths" (or --reads yes). Split independent work when room allows; queued starts resume automatically. Hand in with worker-done --result "...". Director reports results and questions through hooks; never poll helpers.\n- Builds, long tests, windows: heavy -- <command>, in the background.\n- If team reports show declining accuracy, use manager-reload or worker-reload to restore context without repeating work.\n- Inspect: team --json. Guide: help. Control: manager-message, -pause, -resume, -reload, -rename, -remove; worker-move --under "Manager".'

describe('what each role is told', () => {
  it('a manager brings work together and hands every job on, a small one too', () => {
    const { manager } = defaultRoles
    expect(manager).toContain('do none of it yourself')
    expect(manager).toContain('Every piece goes to a helper, also a single small job')
    expect(manager).toContain('Start one helper per independent item at once, side by side')
    expect(manager).toContain('join their results and report back')
    expect(manager).not.toMatch(/work alone|small step/i)
  })
  it('the Director works through managers and is not told to start helpers', () => {
    expect(defaultRoles.director).toContain('small ones too')
    expect(defaultRoles.director).not.toMatch(/worker-start|handle small tasks/)
  })
  it('a helper does its task itself: the note of a manager never reaches it', () => {
    expect(roleFor(defaultRoles, { depth: 0 })).toBe(defaultRoles.director)
    expect(roleFor(defaultRoles, { depth: 1, kept: true })).toBe(defaultRoles.manager)
    expect(roleFor(defaultRoles, { depth: 2 })).toBe(defaultRoles.helper)
    expect(defaultRoles.helper).toContain('Do it yourself')
  })
  it('managers deliver in batches and leave queued helpers their work', () => {
    expect(defaultRoles.manager).toContain('Each piece is checked once')
    expect(defaultRoles.manager).toContain('keep the last version to go back to')
    expect(defaultRoles.manager).toContain(
      'A piece that breaks the batch comes out; the rest still goes.'
    )
    expect(defaultRoles.manager).toContain('Leave queued helpers waiting for room')
  })
  it('every note fits the limit of Settings', () => {
    expect(Object.values(defaultRoles).every(roleFits)).toBe(true)
  })
})

describe('on an existing install', () => {
  it('the notes saved by the version before become the new ones, each role its own', () => {
    expect(migrateRoles({ director: oldDirector, manager: oldManager })).toEqual(defaultRoles)
  })
  it('older manager notes do too', () => {
    const queued = ' Leave queued helpers waiting for room; never do their work yourself.'
    const batch = oldManager.indexOf(' Check each finished piece once on its own')
    const alone = oldManager.indexOf(' When your area has')
    for (const manager of [
      oldManager.replace(queued, ''),
      oldManager.slice(0, batch),
      `${oldManager.slice(0, alone)} Split big work into helpers at once. Work alone only on a small step or final checks.`
    ]) {
      expect(migrateRoles({ ...defaultRoles, manager }).manager).toBe(defaultRoles.manager)
    }
  })
  it('words the person wrote stay, for managers and helpers as before', () => {
    const own = 'My own words for managers.'
    expect(migrateRoles({ director: oldDirector, manager: own })).toEqual({
      director: defaultRoles.director,
      manager: own,
      helper: own
    })
  })
  it('"Add nothing" stays nothing', () => {
    const none = { director: '', manager: '' }
    expect(migrateRoles(none)).toEqual({ ...none, helper: '' })
  })
})

it('every note fits the limit under which the settings screen saves', () => {
  expect(Object.values(defaultRoles).filter((note) => !roleFits(note))).toEqual([])
})
