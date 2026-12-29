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
  /** The app's data stays in memory (keep-warm.ts). Only `false` in the saved settings ends that. */
  keepWarm?: boolean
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
  /** A saved share, still used when reading provider limits. */
  keep?: number
  /** Percent of memory kept free for the person's own programs (2 to 50); unset = default rule. */
  memoryFree?: number
}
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
  minutes: 5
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
    (p.keepWarm === undefined || typeof p.keepWarm === 'boolean') &&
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
/** Read the saved share for the limits display and polling. */
export function teamOf(p?: Partial<Preferences> | null) {
  const k = p?.keep
  return {
    keep:
      typeof k === 'number' && Number.isFinite(k) && k >= 0 && k <= 90
        ? Math.round(k)
        : KEEP_DEFAULT
  }
}
/** Every agent runs the program the same way: its own terminal, unless Real terminal is off. */
export const inTerminal = (p?: Partial<Preferences>) => p?.realTerminal !== false
