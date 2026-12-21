import { normal, type Disk } from './claims'
import type { Board, Chat } from './shared'
export const agent = (id: string, more: Partial<Chat> = {}) =>
  ({
    id,
    name: id,
    parent: 'boss',
    depth: 2,
    state: 'Working',
    start: 0,
    messages: [],
    ...more
  }) as Chat
export const open = (more: Partial<NonNullable<Chat['task']>> = {}) => ({
  state: 'open' as const,
  at: 0,
  ...more
})
export const boss = () => agent('boss', { parent: 'top', kept: true, depth: 1 })
export const board = (...nodes: Chat[]) => [{ areas: [], nodes } as unknown as Board]
/** A computer with only the files named: real spelling per lower case path, and links. */
export const fake = (
  files: string[] = [],
  links: Record<string, string> = {},
  more = {}
): Disk => ({
  home: 'C:\\Users\\Me',
  mac: false,
  real: (p) => files.find((f) => normal(f).toLowerCase() === p.toLowerCase()),
  link: (p) => links[p],
  ...more
})
