import { assess, capacity, fit, type Computer, type Side } from '../shared/agent-map/resources'
import { FRESH, START_PEAK, type Start } from './room'
import { windows } from './runtime'
import { startDisk } from './start-disk'
import type { Chat, Sample, View } from './shared'
import { teamOf, type Preferences } from './preferences'
import { startReading, measure } from './usage'
import { rooms } from './room-state'
import { roomFor } from './start-queue'

export class CapacityError extends Error {}

/**
 * Whose memory an agent takes. The app on Windows: Ubuntu's only for a project in Ubuntu, however
 * many other programs keep an Ubuntu running. The app inside Ubuntu: always Ubuntu's.
 */
export const sideOf = (
  wsl: boolean | undefined,
  data?: Pick<Computer, 'wsl'>,
  onWindows = windows
): Side => (wsl || (!onWindows && data?.wsl) ? 'ubuntu' : 'own')

function applyTeam(settings?: Preferences) {
  const team = teamOf(settings)
  rooms.rules = { keep: team.keep, most: team.mode === 'off' ? undefined : team.atMost }
}

export async function projectRoom(view: View, sample: Sample) {
  const disk = view.folder && (await startDisk(view.folder))
  applyTeam(view.settings)
  const now = Date.now()
  const stale = now - (sample.memoryAt ?? sample.at) > FRESH
  const need = rooms.need({ project: view.folder, side: sideOf(view.wsl, sample) }, now)
  if (view.available.includes('codex')) {
    need.peak = START_PEAK
  }
  const data = { ...sample, disk: disk || sample.disk }
  return {
    ...data,
    ...assess(
      stale ? { ...data, memory: undefined, windows: undefined, wsl: undefined } : data,
      need
    )
  }
}

/**
 * Lets one start through, or says why not. `manual` = the person's own click: it may use the
 * reserve, and only such a click can be forced. An agent's start needs a fresh reading and room.
 */
export async function checkStart(
  force = false,
  manual = true,
  who: Start & { folder?: string } = {},
  settings?: Preferences
) {
  const folder = who.folder || who.project
  const [reading, disk] = await Promise.all([
    startReading(),
    folder ? startDisk(folder) : undefined
  ])
  const sample = reading && disk ? { ...reading, disk } : reading
  const now = Date.now()
  if (settings) {
    applyTeam(settings)
  }
  const start: Start = { ...who, side: who.side ?? sideOf(false, sample) }
  const reason =
    !sample || (!manual && now - (sample.memoryAt ?? sample.at) > FRESH)
      ? 'Waiting for a memory reading.'
      : manual
        ? capacity(sample, rooms.flying(), start)
        : fit(sample, rooms.need(start, now)).why
  if (reason && !(manual && (force || reason.startsWith('Waiting')))) {
    throw new CapacityError(
      disk && reason.includes('disk space') ? `${reason} Check ${disk.folder}.` : reason
    )
  }
  // No wait between the look and the place taken: two starts at once never share one place.
  const slot = sample ? rooms.start(start, now, sample.at) : undefined
  // The room it tells is what is left after this start.
  return (
    sample && {
      ...sample,
      ...assess(sample, rooms.need({ ...start, id: undefined }, now)),
      slot,
      side: start.side
    }
  )
}

export function releaseSlot(slot?: number) {
  rooms.release(slot)
}

export async function queuedReason(returning: boolean, view: View, n: Chat) {
  const data = await measure()
  if (Date.now() - (data.memoryAt ?? data.at) > FRESH) {
    return 'Waiting for a memory reading.'
  }
  n.startSide = sideOf(view.wsl, data)
  applyTeam(view.settings)
  const who = {
    id: n.id,
    agent: n.agent,
    model: n.model,
    project: view.folder,
    side: sideOf(view.wsl, data)
  }
  const sample = returning ? { ...data, limits: [] } : data
  return fit(sample, rooms.need(who, Date.now())).why
}

export async function capacityNow(codex = true) {
  const sample = await startReading()
  if (!sample?.memory) {
    return 'reading'
  }
  const data = roomFor({ ...sample, limits: [] }, codex)
  if (data.room) {
    return ''
  }
  return /app load/.test(data.reason)
    ? 'app load'
    : /processor/.test(data.reason)
      ? 'processor time'
      : /disk/.test(data.reason)
        ? 'disk space'
        : 'memory'
}
