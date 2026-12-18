import { capacity } from '../shared/agent-map/resources'
import { startReading } from './usage'

export class CapacityError extends Error {}

let sampleTime = 0,
  launches = 0
export async function checkStart(force = false, manual = true) {
  const sample = await startReading()
  if (sample && sample.at !== sampleTime) {
    sampleTime = sample.at
    launches = 0
  }
  const reason = sample
    ? capacity({ ...sample, room: Math.max(0, sample.room - launches) })
    : 'Waiting for a memory reading.'
  if (reason && !force && !(manual && reason.startsWith('Waiting'))) {
    throw new CapacityError(reason)
  }
  if (sample) {
    launches++
  }
  return sample
}

export function releaseSlot(at?: number) {
  if (at === sampleTime) {
    launches = Math.max(0, launches - 1)
  }
}
