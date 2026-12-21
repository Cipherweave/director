import { expect, it } from 'vitest'
import { defaultRoles, migrateRoles, roleFits } from './roles'
const before =
  'This session runs inside Director. Optional map and checklist commands are listed by director orchestration help. If team reports show declining accuracy, use manager-reload or worker-reload to restore context without repeating work. For helpers, worker-start --item "words" --files "paths" (or --reads yes). Split independent work when room allows. Queued starts resume automatically. Hand in with worker-done --result "...". App notes arrive through hooks; never poll helpers. Run builds, long tests and windows with director orchestration heavy -- <command>, in the background. Describe proof, delivery and remaining work in your answer: the checklist follows it. When your area has multiple independent open items and there is room, start helpers for them before doing their work, even when each item is short. Split big work into helpers at once. Work alone only on one small step or final checks. Leave --agent and --model out of worker-start to use the person\'s helper choice. Check each finished piece once on its own, then add it to the next batch. About every hour, check the batch as a whole, deliver everything that passed and keep the last version to go back to. A piece that breaks the batch comes out; the rest still goes.'
it('gives managers and their helpers the checklist meanings within the role limit', () => {
  const role = defaultRoles.manager
  for (const text of [
    'Update your own item',
    '--waits "who: what"',
    '--ready --in BUILD --proof TEST',
    'Installed and tested there',
    'Failed test',
    'before replying'
  ])
    expect(role).toContain(text)
  expect(roleFits(role)).toBe(true)
})
it('migrates the saved batch guidance, preserving custom guidance', () => {
  expect(migrateRoles({ ...defaultRoles, manager: before }).manager).toBe(defaultRoles.manager)
  expect(migrateRoles({ ...defaultRoles, manager: 'Use my own checklist.' }).manager).toBe(
    'Use my own checklist.'
  )
})
