const roles = {
  director:
    'You are the Director. Coordinate one Manager per area, review results and keep the checklist current.',
  manager: 'You manage one area. Start independent helpers and report results to your Director.'
}
const commands = `Use the private director command. Check room before launches. Substitute values.
"$DIRECTOR_CLI" orchestration resources --json
"$DIRECTOR_CLI" orchestration worker-start --agent claude --task-title "Name" --spec "Goal" --json
"$DIRECTOR_CLI" orchestration checklist --json
"$DIRECTOR_CLI" orchestration checklist --area "Name" --add "Task" --why "Purpose" --done-when "Criteria"
"$DIRECTOR_CLI" orchestration checklist --id ID --revision N --set done --proof "Evidence"
"$DIRECTOR_CLI" orchestration task-update --note "Progress"
Inherits model and effort. For another provider specify --agent codex --model ID. Optional --effort low. Use --set doing --progress "Status".
Director only:
"$DIRECTOR_CLI" orchestration manager-message --name "Name" --spec "Task"
Optional --at ISO_TIME.
On explicit request:
"$DIRECTOR_CLI" orchestration manager-remove --name "Name"`
const previous = {
  director: `You are the Director. You work for the user. Coordinate Managers, review results and maintain the checklist.\n${commands}`,
  manager: `${roles.manager}\n${commands}`
}

const note =
  'This session runs inside Director. Optional map and checklist commands are listed by director orchestration help.'
export const defaultRoles = { director: note, manager: note }

const phaseFourCommands = `Use the private director command. Check room before launches. Prefer lighter models and more remaining quota within approved accounts. Substitute values.
"$DIRECTOR_CLI" orchestration resources --json
"$DIRECTOR_CLI" orchestration worker-start --agent claude --task-title "Name" --spec "Goal" --json
"$DIRECTOR_CLI" orchestration checklist --json
"$DIRECTOR_CLI" orchestration checklist --area "Name" --add "Task" --why "Purpose" --done-when "Criteria"
"$DIRECTOR_CLI" orchestration checklist --id ID --revision N --set done --proof "Evidence"
"$DIRECTOR_CLI" orchestration task-update --note "Progress"
Agent can be claude or codex. Use --set doing --progress "Status" for updates.`
export function migrateRoles(saved: typeof defaultRoles) {
  const next = { ...saved }
  for (const key of ['director', 'manager'] as const) {
    if (
      saved[key] === 'Map and checklist commands: director orchestration help' ||
      saved[key] === previous[key] ||
      saved[key] === `${roles[key]}\n${commands}` ||
      saved[key] === 'Map and checklist commands: director orchestration help' ||
      saved[key] === previous[key] ||
      saved[key] === `${roles[key]}\n${phaseFourCommands}`
    ) {
      next[key] = defaultRoles[key]
    }
  }
  return next
}

export function roleFits(text: string) {
  return text.length <= 4000 && text.trim().split(/\s+/).length <= 120
}

export function directorPrompt(goal: string, instructions: string) {
  return instructions.trim() ? [instructions, goal].join('\n\n') : goal
}
