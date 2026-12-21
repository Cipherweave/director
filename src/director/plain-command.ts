/** What a command without a description does, in plain words. The command itself shows on click. */
const NAMED =
  /director(?:\.exe|\.cmd)?\\?["']?\s+orchestration\s+(?:(manager|worker)-)?([a-z]+(?:-[a-z]+)?)/

/** The value after `--name`: in double, single or escaped quotes, or bare. A variable names nobody. */
function named(command: string, flag: string) {
  const found = new RegExp(
    `--${flag}[ =]+(?:\\\\?"([^"\\\\]+)|\\\\?'([^'\\\\]+)|([^\\s"'\\\\]+))`
  ).exec(command)
  const name = (found?.[1] ?? found?.[2] ?? found?.[3])?.trim()
  return name && !/[$`]/.test(name) ? name : 'another agent'
}

/** The app's own commands, by which an agent works with its team: "Sent a message to Web site". */
function ofTheApp(command: string) {
  const found = NAMED.exec(command)
  if (!found) {
    return undefined
  }
  const [, who, verb] = found
  if (who) {
    const name = named(command, 'name')
    const started = named(command, verb === 'start' && who === 'worker' ? 'task-title' : 'name')
    const did: Record<string, string> = {
      message: `Sent a message to ${name}`,
      start: `Started ${started}`,
      attach: `Added ${name}`,
      pause: `Paused ${name}`,
      resume: `Resumed ${name}`,
      reload: `Reloaded ${name}`,
      stop: `Stopped ${name}`,
      remove: `Removed ${name}`,
      rename: `Renamed ${name}`,
      move: `Moved ${name}`,
      done: 'Reported its result'
    }
    return did[verb] ?? 'Worked with the team'
  }
  const did: Record<string, string> = {
    checklist: /\s--(?!json\b)[a-z]/.test(command.slice(found.index))
      ? 'Updated the checklist'
      : 'Read the checklist',
    team: 'Looked at the team',
    'task-update': 'Noted its progress',
    help: 'Read the help'
  }
  return did[verb] ?? 'Worked with the team'
}

const KNOWN: [RegExp, string][] = [
  [
    /\b(?:vitest|jest|pytest|playwright test|(?:npm|pnpm|yarn|go|cargo)(?: run)? test)\b/,
    'Run the tests'
  ],
  [/^git\b/, 'Use Git'],
  [/^(?:rg|grep|ugrep|findstr|select-string)\b/i, 'Search the files'],
  [/^(?:ls|dir|find|fd|tree|get-childitem)\b/i, 'Look through the files'],
  [/^(?:cat|head|tail|less|type|get-content|sed -n)\b/i, 'Read a file'],
  [/^(?:sleep|start-sleep)\b/i, 'Wait']
]

export function plainCommand(command: string) {
  const own = ofTheApp(command)
  if (own) {
    return own
  }
  // The program wraps its commands in a shell, and most begin with the way to a folder.
  const bare = command
    .replace(/^\s*(?:\S*[\\/])?(?:bash|sh|zsh|pwsh|powershell)(?:\.exe)?(?:\s+-\w+)+\s+["']?/i, '')
    .replace(/^(?:\s*#[^\n]*\n)+/, '')
    .replace(/^\s*cd\s+[^;&\n]+(?:&&|;|\n)\s*/, '')
    .trim()
  return KNOWN.find(([form]) => form.test(bare))?.[1] ?? 'Run a command'
}
