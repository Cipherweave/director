import { dev } from './channel'
import type { Program } from './shared'
export type Preset = { folder?: string; agent?: Program; model?: string; effort?: string }
export type Preferences = {
  director: Preset
  manager: Preset
  helper: Preset
  recordSignals?: boolean
  claudeContext?: boolean
  realTerminal?: boolean
  force: boolean
  size: string
  motion: string
  shell: string
  font: number
  waiting: boolean
  done: boolean
  minutes: number
}
export const initial: Preferences = {
  director: {},
  manager: {},
  helper: {},
  recordSignals: false,
  claudeContext: false,
  realTerminal: dev,
  force: false,
  size: 'Normal',
  motion: 'System',
  shell: 'Default',
  font: 14,
  waiting: false,
  done: false,
  minutes: 5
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
    [p.force, p.waiting, p.done].every((v) => typeof v === 'boolean') &&
    [p.director, p.manager, p.helper].every(
      (d) =>
        (!d.agent || ['claude', 'codex'].includes(d.agent)) &&
        (!d.model || /^[a-z0-9.[\]-]{1,96}$/i.test(d.model)) &&
        (!d.effort || ['low', 'medium', 'high', 'xhigh', 'max'].includes(d.effort))
    )
  )
}
