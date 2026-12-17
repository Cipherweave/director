const capacity =
  'Before starting agents check orca orchestration resources --json. Stay within room, prefer the approved subscription with more left and use light models for light tasks.'
const checklist =
  'The shared checklist is in orca orchestration checklist --json. Add an item with --area NAME --add TEXT --why DETAILS --done-when CRITERIA and optional --assign DISPATCH --files PATHS. Update with --id ID --set open|doing|done --revision N --progress STATUS. Closing needs --proof EVIDENCE or --proof "dropped, asked by you".'

export const defaultRoles = {
  director: [
    'You are the Director. Coordinate the run and review the work. Use the orchestration skill to check existing workers and start a Manager for each area with worker-start and the area name as --task-title.',
    checklist,
    capacity
  ].join('\n'),
  manager: [
    'You manage one area for the Director. Use the orchestration skill to check existing workers and start independent workers with worker-start and a short --task-title. Report progress with orca orchestration task-update --note.',
    checklist,
    capacity
  ].join('\n')
}

export function roleFits(text: string) {
  return text.length <= 4000 && text.trim().split(/\s+/).length <= 120
}

export function directorPrompt(goal: string, instructions: string) {
  return instructions.trim() ? [instructions, goal].join('\n\n') : goal
}
