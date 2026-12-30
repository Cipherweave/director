// The words of the start notes and reminders about the checklist, all here so they are easy to
// change. A start note already saved on a board is replaced only if migrateRoles (roles.ts) knows it.

/** The one rule, the same for the Director and managers; `Before` is what the version before saved. */
export const lookAtRowsBefore =
  'Look at your checklist and bring it up to date each time you start an agent or get a message from below.'
export const lookAtRows = `${lookAtRowsBefore} Rows are few and high level: each says in everyday words what the person gets, no trade or build words. Several agents share one row, each on a part; parts go in its progress line. A new row only for something new the person asked for.`

/** For managers. */
export const ownRows =
  'You keep your own checklist rows. In the same step in which a helper starts, finishes, is interrupted or comes back, you update its row: finished, running, missing. When the job is finished you say so to the Director with proof; the Director looks and ticks it off. Rows are few and high level.'
/** Words for one that was interrupted may only be late: a second sending arrives twice. */
export const lookFirst =
  'After an interruption look at the helper before sending again: nothing twice.'
/** For the Director: the other half of it. */
export const ticksOff =
  'Each manager keeps its own rows. When it says a job is finished, look at the result and tick the row off. Rows are few and high level: each says in everyday words what the person gets.'

/** How managers and helpers report, asked for by the person: no form, no gate. */
export const evidence =
  'Do not guess: when you report, give the evidence for every claim (a test, a log line, the source you opened) and say what is not proven.'

/** How a helper ends: in its task. */
export const HAND_IN =
  'send your whole result to the agent who started you with SendMessage, if you have that tool; then director orchestration worker-done --result "what you did and found"'
/** Codex has no way to write to another agent: its answer is a file the other one waits for. */
export const CODEX_HAND_IN =
  'write your whole answer into the file your task names: first under another name, then renamed, so that nobody reads half of it. A question that stops you goes there the same way. Then end your turn; the next message comes into this chat'
