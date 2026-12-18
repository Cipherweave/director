export function step(text: string) {
  const first = text
    .trim()
    .split(/\n|(?<=[.!?])\s/)[0]
    .replace(/^[#*\s]+/, '')
    .trim()
  return first.length > 86 ? `${first.slice(0, 85).trimEnd()}…` : first
}
type Input = Record<string, unknown>
export function activity(name: string, input: Input = {}) {
  const path = String(input.file_path ?? input.path ?? '')
  const file = path.split('/').at(-1)
  const label: Record<string, string> = {
    Bash: 'Run a command',
    Read: `Read ${file}`,
    Edit: `Edit ${file}`,
    Write: `Write ${file}`,
    Grep: `Search for ${input.pattern ?? 'text'}`,
    Glob: `Find ${input.pattern ?? 'files'}`,
    WebSearch: `Search for ${input.query ?? 'information'}`,
    WebFetch: 'Read a web page',
    fileChange: 'Update files',
    tool: 'Use a tool',
    webSearch: 'Search the web'
  }
  const note = step(String(input.description || label[name] || name.replaceAll('_', ' ')))
  const command = String(input.command || input.pattern || path || input.query || input.url || name)
  return { note, command }
}
