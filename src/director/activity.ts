import type { Frame } from './frame'
import type { Event } from './provider'
import { plainCommand } from './plain-command'
export function step(text: string) {
  const first = text
    .trim()
    .split(/\n|(?<=[.!?])\s/)[0]
    .replace(/^[#*\s]+/, '')
    .trim()
  return first.length > 86 ? `${first.slice(0, 85).trimEnd()}…` : first
}
type Input = Record<string, unknown>
const SHELL = /^(?:bash|shell|powershell|exec_command|local_shell|commandExecution)$/i
/** Keys and tokens a command line may carry never reach a title (titles reach the map). */
const masked = (text: string) => text.replace(/[\w+/=-]{24,}/g, '…')
const words = (name: string) => {
  const text = name
    .replace(/^mcp__.+?__/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll(/[_-]+/g, ' ')
    .trim()
    .toLowerCase()
  // One word is the tool's own name: say what happens instead.
  if (!text || text === 'tool') {
    return 'Use a tool'
  }
  const said = text[0].toUpperCase() + text.slice(1)
  return text.includes(' ') || name.startsWith('mcp__') ? said : `Use ${name}`
}
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
function firstLine(value: unknown) {
  return text(value)
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'))
}
function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}
type Kind = 'shell' | 'read' | 'edit' | 'write' | 'search' | 'find' | 'web' | 'page' | 'helper'
function kind(name: string): Kind | undefined {
  if (SHELL.test(name)) {
    return 'shell'
  }
  const kinds: Record<string, Kind> = {
    Read: 'read',
    Edit: 'edit',
    MultiEdit: 'edit',
    NotebookEdit: 'edit',
    fileChange: 'edit',
    Write: 'write',
    Grep: 'search',
    Glob: 'find',
    WebSearch: 'web',
    webSearch: 'web',
    WebFetch: 'page',
    Agent: 'helper',
    Task: 'helper'
  }
  return kinds[name]
}
/**
 * The one title of a step, for the Chat row and the map's second line alike:
 * "Check what survived the restart", "Edit program.ts", "Search for footer". Never a bare tool name.
 */
export function title(name: string, input: Input = {}) {
  const paths = text(input.file_path ?? input.path ?? input.notebook_path)
    .split('\n')
    .filter(Boolean)
  const file = paths[0]?.split(/[\\/]/).at(-1) ?? ''
  const pattern = text(input.pattern)
  const about = firstLine(input.description)
  const titles: Record<Kind, string> = {
    shell: masked(about ?? '') || plainCommand(text(input.command)),
    read: file ? `Read ${file}` : 'Read a file',
    edit: paths.length > 1 ? `Edit ${paths.length} files` : file ? `Edit ${file}` : 'Edit files',
    write: file ? `Write ${file}` : 'Write a file',
    search: pattern ? `Search for ${pattern}` : 'Search the files',
    find: pattern ? `Find ${pattern}` : 'Find files',
    web: text(input.query) ? `Search the web for ${text(input.query)}` : 'Search the web',
    page: host(text(input.url)) ? `Read ${host(text(input.url))}` : 'Read a web page',
    helper: about || text(input.name) || 'Start a helper'
  }
  const k = kind(name)
  const named: Record<string, string> = {
    TodoWrite: 'Update the to-do list',
    update_plan: 'Update the plan',
    Skill: text(input.skill) ? `Use the ${text(input.skill)} skill` : 'Use a skill',
    ToolSearch: 'Load tools',
    AskUserQuestion: 'Ask you a question'
  }
  return step((k && titles[k]) || named[name] || about || words(name)) || words(name)
}
/** What it is doing now, for the line above the composer: "Run the tests", "Editing program.ts". */
export function doing(name: string, input: Input = {}) {
  const now = title(name, input)
  const k = kind(name)
  if (k === 'shell') {
    return firstLine(input.description) ? now : 'Running a command'
  }
  if (k === 'helper') {
    return input.run_in_background ? `Starting ${now}` : `Waiting for ${now}`
  }
  const verbs: Partial<Record<Kind, [string, string]>> = {
    read: ['Read ', 'Reading '],
    edit: ['Edit ', 'Editing '],
    write: ['Write ', 'Writing '],
    search: ['Search ', 'Searching '],
    find: ['Find ', 'Finding '],
    page: ['Read ', 'Reading ']
  }
  const verb = k && verbs[k]
  return verb && now.startsWith(verb[0])
    ? verb[1] + now.slice(verb[0].length)
    : k === 'web'
      ? 'Searching the web'
      : now
}
export function activity(name: string, input: Input = {}) {
  const path = String(input.file_path ?? input.path ?? '')
  const command = String(
    input.command || input.pattern || path || input.query || input.url || input.description || name
  )
  return { note: title(name, input), doing: doing(name, input), command }
}

export function toolStart(name: string, input: Input = {}, toolId?: string) {
  const stepCommand =
    SHELL.test(name) && typeof input.command === 'string' ? input.command : undefined
  return {
    ...activity(name, input),
    toolId,
    ...(stepCommand && { stepCommand })
  }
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
    receive(toolStart('Bash', { description, command: item.command }, item.id))
  } else if (f.method === 'item/started' && item?.type === 'fileChange') {
    receive({
      ...activity('fileChange', { path: item.changes?.map((x) => x.path).join('\n') }),
      toolId: item.id
    })
  } else if (f.method === 'item/started' && item?.type === 'webSearch') {
    receive({ ...activity('webSearch', { query: item.query }), toolId: item.id })
  }
}
