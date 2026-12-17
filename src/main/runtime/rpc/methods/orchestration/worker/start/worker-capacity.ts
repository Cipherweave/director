import { resources } from '../../../../../../memory/map-resources'
import { percent } from '../../../../../../../shared/agent-map/resources'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'

export async function workerCapacity(runtime: OrcaRuntimeService, override: boolean) {
  const sample = await resources(runtime)
  const pressure = (percent(sample.memory) ?? 0) > 92 || sample.room === 0
  if (pressure && !override) {
    throw new OrchestrationError(
      'invalid_argument',
      `${sample.summary}. Wait for capacity or ask the person to use --force.`,
      { effectsApplied: false }
    )
  }
  return pressure ? `Warning: ${sample.summary}` : sample.summary
}
export function withCapacity(
  started: unknown,
  capacity: string,
  linkedItem?: unknown,
  mode?: unknown
) {
  return started && typeof started === 'object'
    ? {
        ...started,
        resources: capacity,
        ...(mode ? { mode } : {}),
        ...(linkedItem ? { linkedItem } : {})
      }
    : started
}
