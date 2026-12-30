// Who takes how much of one reading of this computer: the chunks of a half circle.

export type Metric = 'memory' | 'cpu' | 'gpu' | 'disk'

/**
 * One chunk. `percent` is of the whole computer, as the number in the middle: the chunks of one
 * reading add up to that number, and the inner chunks of one add up to it.
 */
export type Part = {
  key: string
  name: string
  /**
   * program: one named program, all its processes together. director: the app and every agent it runs.
   * system: Windows, macOS or Linux itself, with memory that several programs share.
   * rest: programs too small for a chunk of their own. unknown: in use, but nothing says by whom.
   */
  kind: 'program' | 'director' | 'system' | 'rest' | 'unknown'
  percent: number
  bytes?: number
  /** Director only: the app itself, the leading chat, each manager with its helpers. */
  parts?: Part[]
  /** Why there is no closer look, in plain words for the person. */
  note?: string
}

export type Shares = {
  metric: Metric
  at: number
  /** The number in the middle at that moment. */
  percent: number
  parts: Part[]
  /** Why nothing can be split here, in plain words. Then `parts` is empty. */
  note?: string
}
