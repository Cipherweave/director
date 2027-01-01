import { expect } from 'vitest'

/** Prepare inputs outside the clock and alternate sizes to share changes in machine load. */
export function expectSubquadratic(
  size: number,
  prepare: (size: number) => () => void,
  limit = 3.3,
  now = () => performance.now()
) {
  const small = prepare(size)
  const large = prepare(size * 2)
  const time = (work: () => void) => {
    const start = now()
    work()
    return now() - start
  }

  small()
  large()
  const samples = Array.from({ length: 4 }, () => [time(small), time(large)] as const)
  const n = Math.min(...samples.map(([ms]) => ms))
  const twice = Math.min(...samples.map(([, ms]) => ms))
  expect(twice / n, `best of four: ${n.toFixed(2)} ms and ${twice.toFixed(2)} ms`).toBeLessThan(
    limit
  )
}
