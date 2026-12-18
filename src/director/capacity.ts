import { capacity } from '../shared/agent-map/resources'
import { startReading } from './usage'

export async function checkStart(force = false, manual = true) {
  const sample = await startReading()
  const reason = sample ? capacity(sample) : 'Waiting for a memory reading.'
  if (reason && !force && !(manual && reason.startsWith('Waiting'))) {
    throw new Error(reason)
  }
  return sample
}
