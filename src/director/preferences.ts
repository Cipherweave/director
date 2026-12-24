import type { Program } from './shared'
export type Preset = {
  folder?: string
  ubuntuFolder?: string
  agent?: Program
  model?: string
  /** The person chose exactly this older Opus or Sonnet: it stays when a newer one comes out. */
  exact?: boolean
  effort?: string
}

export function folderFits(folder: string, windows?: boolean, wsl?: boolean) {
  const linux = /^\/(?!\/)/.test(folder)
  if (!windows || wsl) {
    return linux
  }
  return (
    /^[a-z]:[\\/]/i.test(folder) ||
    (/^\\\\[^\\]/.test(folder) && !/^\\\\(?:wsl\$|wsl\.localhost)[\\]/i.test(folder))
  )
}

export function presetFolder(preset?: Preset, windows?: boolean, wsl?: boolean) {
  const folder = (wsl ? preset?.ubuntuFolder : undefined) ?? preset?.folder
  return folder && folderFits(folder, windows, wsl) ? folder : undefined
}
export type Preferences = {
  director: Preset
  manager: Preset
  helper: Preset
  recordSignals?: boolean
  claudeContext?: boolean
  realTerminal?: boolean
  /** Read the answers of the agents and keep the checklist current; costs a small call each. */
  codexAutoReview?: boolean
  /** The relay a Director may be shared through (relayName); empty: that way is not offered. */
  relay?: string
  force: boolean
  size: string
  motion: string
  shell: string
  font: number
  waiting: boolean
  done: boolean
  minutes: number
  /** Team size (round 24). All four are optional: an old settings file has none of them. */
  team?: string
  atMost?: number
  keep?: number
  /** Percent of memory kept free for the person's own programs (2 to 50); unset = default rule. */
  memoryFree?: number
}
export type TeamMode = 'automatic' | 'tell' | 'off'
export type Team = { mode: TeamMode; atMost?: number; keep: number }
export const TEAM_MODES: TeamMode[] = ['off', 'tell', 'automatic']
export const KEEP_DEFAULT = 15
export const initial: Preferences = {
  director: {},
  manager: {},
  helper: {},
  recordSignals: false,
  claudeContext: false,
  realTerminal: true,
  force: false,
  size: 'Normal',
  motion: 'System',
  shell: 'Default',
  font: 14,
  waiting: false,
  done: false,
  minutes: 5,
  team: 'automatic',
  keep: KEEP_DEFAULT
}
/** A relay as a link names it: host, with a port if it is not 443. undefined: not an address of one. */
export function relayName(text: unknown): string | undefined {
  const said = typeof text === 'string' ? text.trim().toLowerCase() : undefined
  if (!said) {
    return said
  }
  const [, host, port] =
    /^(?:(?:https|wss):\/\/)?([a-z0-9.-]{1,253})(?::(\d{1,5}))?\/?$/.exec(said) ?? []
  // A name in the internet, never this computer or a bare number: the way there is always TLS.
  if (!host || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host)) {
    return
  }
  const n = Number(port ?? 443)
  return n < 1 || n > 65535 || host.endsWith('.localhost')
    ? undefined
    : n === 443
      ? host
      : `${host}:${n}`
}
export function validSettings(p: Preferences) {
  return (
    ['Small', 'Normal', 'Large'].includes(p.size) &&
    ['System', 'Always', 'Never'].includes(p.motion) &&
    ['Default', 'PowerShell', 'Command Prompt', 'bash', 'zsh', 'sh'].includes(p.shell) &&
    [12, 14, 16, 18, 20].includes(p.font) &&
    [5, 10, 15, 30, 60].includes(p.minutes) &&
    (p.recordSignals === undefined || typeof p.recordSignals === 'boolean') &&
    (p.claudeContext === undefined || typeof p.claudeContext === 'boolean') &&
    (p.realTerminal === undefined || typeof p.realTerminal === 'boolean') &&
    (p.codexAutoReview === undefined || typeof p.codexAutoReview === 'boolean') &&
    (p.relay === undefined || relayName(p.relay) === p.relay) &&
    [p.force, p.waiting, p.done].every((v) => typeof v === 'boolean') &&
    [p.director, p.manager, p.helper].every(
      (d) =>
        (d.folder === undefined || typeof d.folder === 'string') &&
        (d.ubuntuFolder === undefined || typeof d.ubuntuFolder === 'string') &&
        (!d.agent || ['claude', 'codex'].includes(d.agent)) &&
        (!d.model || /^[a-z0-9._:/[\]-]{1,96}$/i.test(d.model)) &&
        (!d.effort || ['low', 'medium', 'high', 'xhigh', 'max'].includes(d.effort))
    )
  )
}
/**
 * The team settings, read leniently: a missing or wrong value becomes the default and never stops
 * the start. (validSettings does not look at these four for the same reason.)
 */
export function teamOf(p?: Partial<Preferences> | null): Team {
  const mode = TEAM_MODES.find((m) => m === p?.team) ?? 'automatic'
  const n = p?.atMost
  const k = p?.keep
  return {
    mode,
    atMost: typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : undefined,
    keep:
      typeof k === 'number' && Number.isFinite(k) && k >= 0 && k <= 90
        ? Math.round(k)
        : KEEP_DEFAULT
  }
}
/**
 * What an agent may ask for: only less. The mode may go down (automatic > tell > off), the cap may
 * go lower (empty = as many as fit = the highest), the kept share of limits may go up. Anything
 * that would turn it up is ignored; only the person does that, in Settings.
 */
export function turnDownOnly(now: Team, ask: Partial<Team>): Team {
  const rank = (m: TeamMode) => TEAM_MODES.indexOf(m)
  const mode = ask.mode && rank(ask.mode) < rank(now.mode) ? ask.mode : now.mode
  const cap = (n?: number) => (typeof n === 'number' && n >= 1 ? Math.floor(n) : undefined)
  const asked = cap(ask.atMost)
  const atMost =
    asked !== undefined && (now.atMost === undefined || asked < now.atMost) ? asked : now.atMost
  const keep =
    typeof ask.keep === 'number' &&
    Number.isFinite(ask.keep) &&
    ask.keep > now.keep &&
    ask.keep <= 90
      ? Math.round(ask.keep)
      : now.keep
  return { mode, atMost, keep }
}
/** How many more agents to show: the computer's room, held under the person's cap. */
export function roomShown(room: number, running: number, t: Team) {
  return t.mode === 'off' || t.atMost === undefined
    ? room
    : Math.max(0, Math.min(room, t.atMost - running))
}
export const AUTOMATIC_LINE =
  'Automatic: Director counts the room and queues starts that do not fit.'
/** Every agent runs the program the same way: its own terminal, unless Real terminal is off. */
export const inTerminal = (p?: Partial<Preferences>) => p?.realTerminal !== false
