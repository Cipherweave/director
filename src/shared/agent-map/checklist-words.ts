// The words of the start notes and reminders about the checklist, all here so they are easy to
// change. A start note already saved on a board is replaced only if migrateRoles (roles.ts) knows it.

/** The one rule, the same for the Director and managers; `Before` is what the version before saved. */
export const lookAtRowsBefore =
  'Look at your checklist and bring it up to date each time you start an agent or get a message from below.'
export const lookAtRows = `${lookAtRowsBefore} Rows are few and high level: each says in everyday words what the person gets, no trade or build words. Several agents share one row, each on a part; parts go in its progress line. A new row only for something new the person asked for.`

/** How managers and helpers report, asked for by the person: no form, no gate. */
export const evidence =
  'Do not guess: when you report, give the evidence for every claim (a test, a log line, the source you opened) and say what is not proven.'

/** To a manager whose row the Director sent back. */
export const sentBack = (by: string, item: string, why: string) => `${by} sent back ${item}: ${why}`

/** How a helper hands in: in its task and in the reminder that the task is still open. */
export const HAND_IN = 'director orchestration worker-done --result "what you did and found"'
