/** Director's Claude status hooks as a plugin folder, for a Claude whose config folder Director never hooked. */
export const CLAUDE_HOOK_PLUGIN_DIR_ENV = 'DIRECTOR_CLAUDE_HOOK_PLUGIN_DIR'

export const CLAUDE_HOOK_PLUGIN_NAME = 'director-status-hooks'

// Base64 of the fixed `$ProgressPreference='SilentlyContinue'; ` lead every Director -EncodedCommand hook starts with.
const DIRECTOR_ENCODED_HOOK_LEAD =
  'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsA'

/** Matches any Director-managed hook command in a settings file: script paths with either separator (JSON-escaped), the native .exe, encoded PowerShell. */
export const CLAUDE_MANAGED_HOOK_COMMAND_PATTERN = String.raw`\.director.{1,2}agent-hooks|director-agent-hook\.exe|-EncodedCommand ${DIRECTOR_ENCODED_HOOK_LEAD}`
