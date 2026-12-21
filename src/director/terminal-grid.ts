import type { Command } from './shared'
import { newSize } from './screen-report'

type Grid = [cols: number, rows: number]

export type TerminalStart = { agent: string; size?: Grid }

/** All agents share one pane. A hidden program needs its size before the first line wraps. */
export function terminalGrid() {
  let measured: Grid | undefined
  const sizes = new Map<string, Grid>()
  return {
    start(id: string, background: boolean): Command | undefined {
      if (background && measured) {
        sizes.set(id, measured)
        return { action: 'size', id, x: measured[0], y: measured[1] }
      }
    },
    resize(id: string, command: Command, local: boolean) {
      const size = newSize(command)
      if (size) {
        sizes.set(id, size)
        if (local) {
          measured = size
        }
      }
    },
    current: (id: string) => sizes.get(id),
    close: (id: string) => sizes.delete(id)
  }
}
