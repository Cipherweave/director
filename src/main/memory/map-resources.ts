import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { assess, type Computer } from '../../shared/agent-map/resources'
import { computer } from './map-computer'
import { limitsReader } from './map-limits'

const quotas = limitsReader()
let last: Computer | undefined
let sampling: Promise<Computer> | undefined
export async function resources(runtime: OrcaRuntimeService) {
  if (!last || Math.abs(Date.now() - last.at) >= 1450) {
    sampling ??= computer().finally(() => {
      sampling = undefined
    })
    last = await sampling
  }
  const limits = quotas(runtime.getUsageRateLimits?.()?.mapUsage?.() ?? {}, Date.now())
  return assess({ ...last, limits })
}
