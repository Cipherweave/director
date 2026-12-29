// What the window calls an agent and a command it left running. Only words for the eye: agents know
// each other by `name` and `id`, and neither is touched here.
import type { AgentNode, MapArea } from './types'
import { sameName } from './layers'

/** A name as others write to it: Claude Code gets it in one line, with single spaces. */
export const addressOf = (name = '') => name.replace(/\s+/g, ' ').trim()

/** Whether an agent answers to this name, or its running program still does since before a rename. */
export const answersTo = (n: { name: string; address?: string }, name: string) =>
  [n.name, n.address].some((x) => x !== undefined && sameName(addressOf(x), addressOf(name)))

/** The person's own name for it, if there is one. */
export const called = (n: Pick<AgentNode, 'name' | 'label'>) => n.label || n.name

/**
 * The same for the writer of a line in this agent's chat, known there by name only. Its own lines
 * are its own; a name that several others have says nothing about which of them wrote.
 */
export function calledBy(
  nodes: Pick<AgentNode, 'id' | 'name' | 'label'>[],
  own: Pick<AgentNode, 'id' | 'name' | 'label'>
) {
  // A long chat asks for each of its lines: all agents are looked through once, not once a line.
  let others: Map<string, string | undefined> | undefined
  return (from: string): string | undefined => {
    if (from === own.name) {
      return own.label
    }
    if (!others) {
      others = new Map()
      for (const { name, label } of nodes) {
        others.set(name, others.has(name) ? undefined : label)
      }
    }
    return others.get(from)
  }
}

/** A section with its manager's name goes by what the person calls that manager. */
export function areaName(
  area: Pick<MapArea, 'name' | 'manager'>,
  nodes: Pick<AgentNode, 'id' | 'name' | 'label'>[]
) {
  const manager = area.manager ? nodes.find((n) => n.id === area.manager) : undefined
  return manager?.label && sameName(area.name, manager.name) ? manager.label : area.name
}

const FOR = String.raw`(?:wait|waits|waiting|until|when|once)`
const WORDS: [string, RegExp][] = [
  ['Waiting', new RegExp(String.raw`\b${FOR}\b`, 'i')],
  ['Watching', /\b(?:watch|watches|watching|watcher|warn|monitor|monitoring|follow|observe)\b/i],
  ['Testing', /\b(?:test|tests|tested|testing|check|checks|checking|recheck|verify)\b/i],
  ['Building', /\b(?:build|builds|building|rebuild|compile|package)\b/i]
]
const COMMANDS: [string, RegExp][] = [
  ['Watching', /\btail\b[^|;&\n]*\s(?:-\w*[fF]\b|--follow)|\binotifywait\b|\bwatch\s+-/],
  ['Waiting', /\b(?:until|while|for)\b[\s\S]*\bsleep\b|^\s*sleep\b/],
  [
    'Testing',
    /\b(?:vitest|pytest|jest|mocha|playwright|(?:go|npm|pnpm|yarn|cargo) (?:run )?test)\b/i
  ],
  [
    'Building',
    /\b(?:webpack|esbuild|vite build|rollup|makensis|tsc|make|(?:go|npm|pnpm|yarn|cargo) (?:run )?build)\b/i
  ]
]
/** Written for a person, not a piece of a command. */
const plain = (text: string) => !/[;|&=$<>{}`\\~]|\.\w+\/|^\S*\//.test(text)

/** One quiet word for a command that runs on: its first word about what it does, else what the command is. */
export function taskWord({ name, command }: Pick<AgentNode, 'name' | 'command'>) {
  if (plain(name)) {
    const found = WORDS.flatMap(([word, re]) => {
      const at = name.search(re)
      return at < 0 ? [] : [{ word, at }]
    }).sort((a, b) => a.at - b.at)
    if (found[0]) {
      return found[0].word
    }
  }
  const text = command || (plain(name) ? '' : name)
  return COMMANDS.find(([, re]) => re.test(text))?.[0] ?? 'Running'
}
