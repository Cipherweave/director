const roles = {
  director:
    'You are the Director. Coordinate one Manager per area, review results and keep the checklist current.',
  manager: 'You manage one area. Start independent helpers and report results to your Director.'
}
const commands = `Use the private director command. Check room before launches. Prefer lighter models and more remaining quota within approved accounts. Substitute values.
"$DIRECTOR_CLI" orchestration resources --json
"$DIRECTOR_CLI" orchestration worker-start --agent claude --task-title "Name" --spec "Goal" --json
"$DIRECTOR_CLI" orchestration checklist --json
"$DIRECTOR_CLI" orchestration checklist --area "Name" --add "Task" --why "Purpose" --done-when "Criteria"
"$DIRECTOR_CLI" orchestration checklist --id ID --revision N --set done --proof "Evidence"
"$DIRECTOR_CLI" orchestration task-update --note "Progress"
Agent can be claude or codex. Use --set doing --progress "Status" for updates.`
export const defaultRoles = {
  director: `${roles.director}\n${commands}`,
  manager: `${roles.manager}\n${commands}`
}

export function roleFits(text: string) {
  return text.length <= 4000 && text.trim().split(/\s+/).length <= 120
}

export function directorPrompt(goal: string, instructions: string) {
  return instructions.trim() ? [instructions, goal].join('\n\n') : goal
}
