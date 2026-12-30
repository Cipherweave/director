// For the test only: the starting thread on a computer where each start takes SLOW_START ms.
import { setSyncSpawnBoundary } from '@director/process-host/spawn-observer'

const nobody = new Int32Array(new SharedArrayBuffer(4))
setSyncSpawnBoundary({
  enter: () => (Atomics.wait(nobody, 0, 0, Number(process.env.SLOW_START ?? 0)), 0),
  exit: () => undefined
})
void import('./start-aside-worker')
