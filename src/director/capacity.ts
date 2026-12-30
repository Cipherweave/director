import { assess, capacity, type Computer, type Side } from '../shared/agent-map/resources'
import { FRESH, type Start } from './room'
import { windows } from './runtime'
import { startDisk } from './start-disk'
import type { Chat, Sample, View } from './shared'
import { startReading } from './usage'
import { rooms } from './room-state'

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

export async function projectRoom(view: View, sample: Sample) {
  const disk = view.folder && (await startDisk(view.folder))
  const now = Date.now()
  const stale = now - (sample.memoryAt ?? sample.at) > FRESH
  const need = rooms.need({ project: view.folder, side: sideOf(view.wsl, sample) })
  const data = { ...sample, disk: disk || sample.disk }
  return {
    ...data,
    ...assess(
      stale ? { ...data, memory: undefined, windows: undefined, wsl: undefined } : data,
      need
    )
  }
}

async function readRoom(who: Start & { folder?: string }) {
  const folder = who.folder || who.project
  const [reading, disk] = await Promise.all([
    startReading(),
    folder ? startDisk(folder) : undefined
  ])
  const now = Date.now()
  const recent = reading && now - (reading.memoryAt ?? reading.at) <= FRESH
  const sample = {
    at: now,
    agents: [],
    limits: [],
    ...reading,
    memory: recent ? reading?.memory : undefined,
    windows: recent ? reading?.windows : undefined,
    wsl: recent ? reading?.wsl : undefined,
    disk: disk ?? reading?.disk
  }
  const start = { ...who, side: who.side ?? sideOf(false, sample) }
  return { sample, start }
}

/** Check the computer once. Only a start from the app window can override a refusal. */
export async function checkStart(
  force = false,
  manual = true,
  who: Start & { folder?: string } = {}
) {
  const { sample, start } = await readRoom(who)
  const reason = capacity(sample, rooms.flying())
  if (reason && !reason.startsWith('Waiting') && !(manual && force)) {
    throw new CapacityError(reason)
  }

  const slot = rooms.start(start, Date.now())
  return {
    ...assess(sample, rooms.need({ ...start, id: undefined })),
    slot,
    side: start.side
  }
}

export function releaseSlot(slot?: number) {
  rooms.release(slot)
}

/** Reload uses the same check for its replacement terminal. */
export async function queuedReason(_returning: boolean, view: View, n: Chat) {
  const { sample, start } = await readRoom({
    id: n.id,
    agent: n.agent,
    project: view.folder,
    folder: n.folder || view.folder,
    side: view.wsl ? 'ubuntu' : undefined
  })
  n.startSide = start.side
  const reason = capacity(sample, rooms.flying())
  return reason.startsWith('Waiting') ? '' : reason
}

export async function capacityNow() {
  const { sample } = await readRoom({})
  if (!sample.memory) {
    return 'reading'
  }
  // The same rule as any other start: only what truly does not fit waits.
  const reason = capacity(sample, rooms.flying())
  if (reason.startsWith('Waiting')) {
    return 'reading'
  }
  return !reason ? '' : /disk/.test(reason) ? 'disk space' : 'memory'
}
