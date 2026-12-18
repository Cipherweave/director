import type { Frame } from './frame'
import type { Event } from './provider'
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
  const file = path.split(/[\\/]/).at(-1)
  const label: Record<string, string> = {
    Bash: /\b(?:pytest|test|vitest|jest)\b/i.test(String(input.command))
      ? 'Running the tests'
      : 'Running a command',
    Read: `Reading ${file}`,
    Edit: `Editing ${file}`,
    Write: `Writing ${file}`,
    Grep: `Searching for ${input.pattern ?? 'text'}`,
    Glob: `Finding ${input.pattern ?? 'files'}`,
    WebSearch: `Searching for ${input.query ?? 'information'}`,
    WebFetch: 'Reading a web page',
    fileChange: 'Updating files',
    tool: 'Using a tool',
    webSearch: 'Searching the web'
  }
  const note = step(
    String(
      String(input.description ?? '')
        .replace(/^Read /, 'Reading ')
        .replace(/^Search /, 'Searching ')
        .match(/^(?:Reading|Searching|Running|Checking|Writing|Updating) .+/)?.[0] ||
        label[name] ||
        `Using ${name.replaceAll('_', ' ')}`
    )
  )
  const command = String(input.command || input.pattern || path || input.query || input.url || name)
  return { note, command }
}

export function codexActivity(f: Frame, receive: (event: Event) => void) {
  if (f.method === 'item/agentMessage/delta' && f.params?.delta) {
    receive({ delta: f.params.delta })
  }
  const item = f.params?.item
  if (
    f.method === 'item/completed' &&
    item?.id &&
    ['commandExecution', 'fileChange', 'webSearch'].includes(item.type ?? '')
  ) {
    receive({
      finished: item.id,
      failed: item.status === 'failed' || item.status === 'declined' || !!item.exitCode
    })
  }
  if (f.method === 'item/completed' && item?.type === 'agentMessage') {
    receive({ say: item.text })
  }
  if (f.method === 'item/started' && item?.type === 'commandExecution') {
    const action = item.commandActions?.[0]
    const description =
      action?.type === 'read'
        ? `Read ${action.name ?? 'file'}`
        : action?.type === 'search'
          ? `Search for ${action.query ?? 'text'}`
          : undefined
    receive({ ...activity('Bash', { description, command: item.command }), toolId: item.id })
  } else if (f.method === 'item/started' && item?.type === 'fileChange') {
    receive({
      ...activity('fileChange', { command: item.changes?.map((x) => x.path).join('\n') }),
      toolId: item.id
    })
  } else if (f.method === 'item/started' && item?.type === 'webSearch') {
    receive({ ...activity('webSearch', { query: item.query }), toolId: item.id })
  }
}
