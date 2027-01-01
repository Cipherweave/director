// What Director's own program says about starts and memory (config/agent-map/host/keeper/tell.go).
// It alone decides; here is only what the map shows. A limit nobody could read is not in it.
export type Limit = 'windows memory' | 'windows promise' | 'memory'
export type StartState = 'waiting' | 'starting' | 'running' | 'stopping' | 'recovering'
export type KeeperSide = 'windows' | 'ubuntu' | 'unix'
type Memory = Partial<Record<Limit, number>>

export type Tell = {
  state: StartState
  short?: Limit
  since: number
  note?: string
  checked: boolean
}
export type KeeperLine = Partial<Omit<Tell, 'checked'>> & {
  id: string
  kind?: 'build' | 'agent'
  side?: KeeperSide
  name?: string
  owner?: string
  held?: Memory
  checked: boolean
  alive: boolean
  unsure?: boolean
}
export type KeeperList = {
  at: number
  free: Memory
  total: Memory
  rows: KeeperLine[]
  room?: Partial<Record<KeeperSide, number>>
}

const LIMITS: Record<Limit, string> = {
  'windows memory': 'Windows memory',
  'windows promise': 'Windows memory',
  memory: 'memory'
}

export const waitingForCheck = (note?: string) => note?.startsWith('Waiting for a memory') ?? false

/** What a start waits for, as it stands on its row and in its pane. Nothing when it does not wait. */
export function waitingText(tell: Omit<Tell, 'since'> & { since?: number }) {
  if (tell.state !== 'waiting') {
    return ''
  }
  const words =
    tell.note && waitingForCheck(tell.note)
      ? tell.note
      : tell.short
        ? `Waiting for free ${LIMITS[tell.short]}`
        : tell.note || 'Waiting for its turn'
  if (!tell.since) return words
  const at = new Date(tell.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return `${words}, since ${at}`
}

/** Host stderr also carries diagnostics and hooks. Only consume a valid keeper report. */
export function readKeeperTell(line: string): Tell | undefined {
  if (!line.startsWith('{')) return
  try {
    const tell = JSON.parse(line)?.keeper as Tell | undefined
    if (
      tell &&
      ['waiting', 'starting', 'running', 'stopping', 'recovering'].includes(tell.state) &&
      Number.isSafeInteger(tell.since) &&
      tell.since >= 0 &&
      typeof tell.checked === 'boolean' &&
      (tell.short === undefined || Object.hasOwn(LIMITS, tell.short)) &&
      (tell.note === undefined || typeof tell.note === 'string')
    )
      return tell
  } catch {
    return
  }
}
