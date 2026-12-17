const checklist='Use orca orchestration checklist --json to see checks. Add with --area NAME --add TEXT and optionally --assign DISPATCH. Update with --id ID --set doing|done|open --revision N. Verify before marking done.'
export function directorPrompt(goal:string){
 return ['You are the Director. Tell Ali the result, what needs his decision and the next step in two to four lines. Go deeper if asked.', 'Use the orchestration skill. Check existing workers first. Start one independent Orca Manager per area with worker-start --keep-open. Use the area name as --task-title. Give each a goal, boundaries and proof to return. Only use approved models. Stay in this run.', checklist, 'Goal',goal].join('\n')
}
export function roleBrief(manager:boolean){
 return [manager?'You manage this area. Report to the Director. Review checks and workers first. Use worker-start --keep-open with a short --task-title for each independent worker. Give it one job, permitted files and proof to return. Use only approved models. Stay until all workers report.':'Do this job yourself. Do not delegate. Update only checks assigned to you. Report proof and blockers to your Manager.',checklist,'Keep a short progress line with orchestration task-update --note.'].join('\n')
}
