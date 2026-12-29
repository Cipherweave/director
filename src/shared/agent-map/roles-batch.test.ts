import { describe, expect, it } from 'vitest'
import { evidence, lookAtRows, lookFirst, ownRows, ticksOff } from './checklist-words'
import { defaultRoles, migrateRoles, roleFits, roleFor } from './roles'

// Word for word what the version before saved.
const oldManager =
  'Director commands: director orchestration help. Hand in with worker-done --result. Notes arrive through hooks; never poll helpers. Use heavy -- for builds, long tests and windows. Declining accuracy: manager-reload or worker-reload restores context without repeating work. Helpers: worker-start --item "words" --files "paths" or --reads yes. When your area has multiple independent open items and there is room, start helpers for them before doing their work, even when each item is short. Split big work into helpers at once. Work alone only on one small step or final checks. Leave --agent and --model out of worker-start to use the person’s helper choice. Check each finished piece once on its own, then batch. Hourly, test and deliver the batch; keep the last version to go back to. A piece that breaks the batch comes out; the rest still goes. Update your own item whenever it changes. Not started: open. Working: doing. Outside wait: doing with --waits "who: what", never ready. worker-done --result "..." --in COMMIT --proof TEST marks ready. Installed commits automatically become done with install proof. Failed test: reopen with why. Managers: read and correct your section before replying. Leave queued helpers waiting for room; never do their work yourself.'
const oldDirector =
  'You run inside Director. It shows work on a map and checklist. Commands start with "director orchestration":\n- Lead through managers to stay free for the person: use the subject\'s checklist section and manager, creating either as needed before work begins (manager-start). Answer questions and choose how to handle small tasks. If the request is unclear, ask one short question.\n- The checklist follows your answers. Say what changed, how you checked, and where the person has it. Done needs proof and delivery. Otherwise say what remains. checklist --waits "who: what" or --after "item" records dependencies.\n- Helpers: worker-start --under "Manager" --item "words" --files "paths" (or --reads yes). Split independent work when room allows; queued starts resume automatically. Hand in with worker-done --result "...". Director reports results and questions through hooks; never poll helpers.\n- Builds, long tests, windows: heavy -- <command>, in the background.\n- If team reports show declining accuracy, use manager-reload or worker-reload to restore context without repeating work.\n- Inspect: team --json. Guide: help. Control: manager-message, -pause, -resume, -reload, -rename, -remove; worker-move --under "Manager".'

describe('what each role is told', () => {
  it('a manager keeps its rows, the Director looks and ticks them off', () => {
    const { director, manager, helper } = defaultRoles
    expect(director.split('\n').at(-1)).toBe(ticksOff)
    expect(manager.split('\n').at(-1)).toBe(ownRows)
    expect(helper).not.toContain(ownRows)
    expect(manager).toContain(lookFirst)
  })
  it('no note says how to work', () => {
    expect(Object.values(defaultRoles).join()).not.toMatch(
      /yourself|small|side by side|batch|hourly|heavy|only the Director|check it|stay free|never/i
    )
  })
  it('each role gets its own note', () => {
    expect(roleFor(defaultRoles, { depth: 0 })).toBe(defaultRoles.director)
    expect(roleFor(defaultRoles, { depth: 1, kept: true })).toBe(defaultRoles.manager)
    expect(roleFor(defaultRoles, { depth: 2 })).toBe(defaultRoles.helper)
  })
  it('every note fits the limit of Settings', () => {
    expect(Object.values(defaultRoles).every(roleFits)).toBe(true)
  })
})

const lastRoles = {
  director:
    'You run inside Director. It shows work on a map and checklist. Commands start with "director orchestration":\n- Lead through managers to stay free for the person. Each subject has one manager (manager-start) and one checklist section; create either when missing. Give every task to the manager of its subject, small ones too: manager-message --name "Name" --spec "task". Managers split it between helpers, join the results and report to you. Answer the person\'s questions. If the request is unclear, ask one short question.\n- Managers keep their checklist rows. A finished row waits for your check: check the real thing, then checklist --done "words" --proof "what you saw", or --failed "words" --proof "why".\n- Director reports results and questions through hooks; never poll your team.\n- If team reports show declining accuracy, use manager-reload or worker-reload to restore context without repeating work.\n- Inspect: team --json. Guide: help. Control: manager-message, -pause, -resume, -reload, -rename, -remove; worker-move --under "Manager".',
  manager:
    'You are a manager in Director. You bring work together and do none of it yourself: take the Director\'s orders, split them between helpers, pass on what one helper needs from another, join their results and report back. Every piece goes to a helper, also a single small job: reading, fixes, builds, tests, delivery.\nStart one helper per independent item at once, side by side: worker-start --item "words" --files "paths" (or --reads yes). Leave --agent and --model out to use the person\'s helper choice. Leave queued helpers waiting for room. Pass things on with worker-message. Notes arrive through hooks; never poll helpers.\nEach piece is checked once: small ones by their own helper, risky ones by another. Then batch. Hourly, have a helper test and deliver the batch; keep the last version to go back to. A piece that breaks the batch comes out; the rest still goes.\nKeep your checklist rows true when you start helpers (worker-start --item "words"), when one reports and when something breaks. Mark: --doing, --ready --proof "how checked" (waits for the check; only the Director ticks done), --failed --proof "why".\nAll commands: director orchestration help. Declining accuracy: worker-reload.',
  helper:
    'You are a helper in Director, started for one task. Do it yourself, check it, and report to the manager who started you: worker-done --result "...". Use heavy -- for builds, long tests and windows.\nUpdate your own checklist item whenever it changes. Mark: --doing, --ready --proof "how checked" (waits for the check; only the Director ticks done), --failed --proof "why". Waiting: --doing --waits "who: what".\nOnly a big task with independent parts needs helpers of its own: worker-start --files "paths" (or --reads yes). Notes arrive through hooks; never poll them.\nAll commands: director orchestration help.'
}

// What versions up to 1.4.7 saved.
const rows =
  'checklist --doing, --ready or --done "words of the row", --failed "words" --proof "why"'
const director147 = `You are the Director in an app that shows your work on a map and a checklist. Below you: managers, one per subject, each with its own checklist section. Below them: their helpers.
Commands start with "director orchestration":
- Start a manager: manager-start --name "Name" --spec "task". Write to one: manager-message --name "Name" --spec "text".
- Results reach you as messages. Read one again: team --name "Name".
- Checklist: checklist --json. Set a row: ${rows}.
- All commands: help.
${lookAtRows}`
const manager147 = `You are a manager in Director, an app that shows your work on a map and a checklist. Above you: the Director, who gets your answers. Below you: the helpers you start.
Commands start with "director orchestration":
- Start a helper: worker-start --task-title "1 to 3 plain words for the thing itself" --spec "task" --item "words of its row". Write to one: worker-message --name "Name" --spec "text".
- Results reach you as messages. Read one again: team --name "Name".
- Your checklist section: checklist --json. Set a row: ${rows}.
- All commands: help.
${evidence}
${lookAtRows}`
const helper147 = `You are a helper in Director, an app that shows your work on a map and a checklist. Above you: the manager who started you.
Commands start with "director orchestration":
- Hand in: worker-done --result "what you did and found".
- Checklist: checklist --json. Set your row: checklist --doing or --ready "words of the row", --failed "words" --proof "why".
- All commands: help.
${evidence}`
// The same two as versions 790109ce and 6f455f73 saved them, before the line about evidence.
// As version 29defaf9 saved it, before the line said what a helper's name should be like.
const roles147 = { director: director147, manager: manager147, helper: helper147 }

// What version 790109ce saved, word for word.
const roles790109ce = {
  director:
    'You are the Director in an app that shows your work on a map and a checklist. Below you: managers, one per subject, each with its own checklist section. Below them: their helpers.\nCommands start with "director orchestration":\n- Start a manager: manager-start --name "Name" --spec "task". Write to one: manager-message --name "Name" --spec "text".\n- Results reach you as messages. Read one again: team --name "Name".\n- Checklist: checklist --json. Set a row: checklist --doing, --ready or --done "words of the row", --failed "words" --proof "why".\n- All commands: help.\nLook at your checklist and bring it up to date each time you start an agent or get a message from below.',
  manager:
    'You are a manager in Director, an app that shows your work on a map and a checklist. Above you: the Director, who gets your answers. Below you: the helpers you start.\nCommands start with "director orchestration":\n- Start a helper: worker-start --task-title "Name" --spec "task" --item "words of its row". Write to one: worker-message --name "Name" --spec "text".\n- Results reach you as messages. Read one again: team --name "Name".\n- Your checklist section: checklist --json. Set a row: checklist --doing, --ready or --done "words of the row", --failed "words" --proof "why".\n- All commands: help.\nLook at your checklist and bring it up to date each time you start an agent or get a message from below.'
}

describe('the rule that rows are few', () => {
  it('is in the one checklist sentence, after what stood there before', () => {
    expect(lookAtRows).toBe(
      'Look at your checklist and bring it up to date each time you start an agent or get a message from below. Rows are few and high level: each says in everyday words what the person gets, no trade or build words. Several agents share one row, each on a part; parts go in its progress line. A new row only for something new the person asked for.'
    )
  })
  it('a helper is asked for by a short plain name, also in the note saved by 29defaf9', () => {
    const now = '--task-title "1 to 3 plain words for the thing itself"'
    expect(defaultRoles.manager).toContain(now)
    const manager = roles147.manager.replace(now, '--task-title "Name"')
    expect(migrateRoles({ ...defaultRoles, manager })).toEqual(defaultRoles)
  })
  it('the notes of 1.4.7, from when Director carried messages, become the new ones', () => {
    expect(migrateRoles(roles147)).toEqual(defaultRoles)
    expect(Object.values(defaultRoles).join()).not.toMatch(/-message|reach you as messages/)
    expect(Object.values(defaultRoles).every((note) => note.includes('SendMessage'))).toBe(true)
  })
  it('reaches chats that are open already: the notes saved by 790109ce become the new ones', () => {
    const saved = migrateRoles({ ...roles790109ce, helper: defaultRoles.helper })
    expect(saved).toEqual(defaultRoles)
    expect(roleFor(saved, { depth: 0 })).toContain('Rows are few and high level')
    expect(roleFor(saved, { depth: 1, kept: true })).toContain('Rows are few and high level')
    // Version 6f455f73 had the longer row rule already, but not yet the line about evidence.
    const without = (note: string) => note.replace(/\n?Do not guess:[^\n]*/, '')
    const roles6f455f73 = {
      director: roles147.director,
      manager: without(roles147.manager).replace('1 to 3 plain words for the thing itself', 'Name'),
      helper: without(roles147.helper)
    }
    expect(roles6f455f73.helper.split('\n').at(-1)).toBe('- All commands: help.')
    expect(migrateRoles(roles6f455f73)).toEqual(defaultRoles)
    expect(roleFor(defaultRoles, { depth: 1, kept: true })).toContain('evidence for every claim')
    expect(roleFor(defaultRoles, { depth: 2 })).toContain('evidence for every claim')
    const own = `${roles790109ce.manager} And my own line.`
    expect(migrateRoles({ ...roles790109ce, manager: own }).manager).toBe(own)
  })
})

describe('on an existing install', () => {
  it('the three notes of the last version become the new ones', () => {
    expect(migrateRoles(lastRoles)).toEqual(defaultRoles)
  })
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
