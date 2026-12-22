// The words of the start notes and reminders about the checklist, all here so they are easy to
// change. A start note already saved on a board is replaced only if migrateRoles (roles.ts) knows it.

/** Start note of the Director. */
export const directorRows =
  'Managers keep their checklist rows. A finished row waits for your check: check the real thing, then checklist --done "words" --proof "what you saw", or --failed "words" --proof "why".'
/** Start note of a manager. */
export const managerRows =
  'Keep your checklist rows true when you start helpers (worker-start --item "words"), when one reports and when something breaks.'
/** Start note of a helper. */
export const helperRows = 'Update your own checklist item whenever it changes.'
export const helperWaiting = 'Waiting: --doing --waits "who: what".'
/** In the start notes of managers and helpers. */
export const itemStates =
  'Mark: --doing, --ready --proof "how checked" (waits for the check; only the Director ticks done), --failed --proof "why".'

/** Under the list, as a turn starts. */
export const setARow =
  'Set a row: director orchestration checklist --doing, --ready or --failed "words of the item" (--proof "how you know"), --link "words" --agent "Name".'
export const noRow = (names: string) => `Working with no row in progress: ${names}.`
export const nobodyOn = (items: string) => `In progress with nobody on it: ${items}.`

/** To a manager whose row the Director sent back. */
export const sentBack = (by: string, item: string, why: string) => `${by} sent back ${item}: ${why}`

/** How a helper hands in: in its task and in the reminder that the task is still open. */
export const HAND_IN =
  'director orchestration worker-done --result "what you did and found" (for built work add --in COMMIT --proof "test that passed")'
