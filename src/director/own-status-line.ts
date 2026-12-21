import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function has(file: string) {
  try {
    return !!JSON.parse(readFileSync(file, 'utf8'))?.statusLine
  } catch {
    return false
  }
}
/** The person's own status line, in their settings or the project's. Director never replaces one. */
export function ownStatusLine(folder: string) {
  return [
    join(homedir(), '.claude', 'settings.json'),
    join(folder, '.claude', 'settings.json'),
    join(folder, '.claude', 'settings.local.json'),
    '/etc/claude-code/managed-settings.json'
  ].some(has)
}
