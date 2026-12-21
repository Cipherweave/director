/** From a to b between two moments, going on at speed v, and never past b. */
export type Ramp = { a: number; b: number; v: number; t0: number; t1: number }

export const still = (b: number): Ramp => ({ a: b, b, v: 0, t0: 0, t1: 0 })
export const ramp = (a: number, b: number, t0: number, t1: number): Ramp => ({ a, b, v: 0, t0, t1 })
export function at(r: Ramp, t: number) {
  if (t >= r.t1) {
    return r.b
  }
  if (t <= r.t0) {
    return r.a
  }
  const u = (t - r.t0) / (r.t1 - r.t0)
  return r.a + (r.b - r.a) * u * u * (3 - 2 * u) + r.v * (r.t1 - r.t0) * u * (1 - u) * (1 - u)
}
/** On to b from where the old one is at t. What already moves that way goes on without a stop. */
export function onward(r: Ramp, b: number, t: number, t0: number, t1: number): Ramp {
  const a = at(r, t)
  const speed = t > r.t0 && t < r.t1 ? at(r, t + 0.5) - at(r, t - 0.5) : 0
  if (speed * (b - a) <= 0) {
    return ramp(a, b, t0, t1)
  }
  // Up to three times the mean speed the curve has no bump.
  const most = (3 * (b - a)) / (t1 - t)
  return { a, b, v: Math.abs(speed) < Math.abs(most) ? speed : most, t0: t, t1 }
}
