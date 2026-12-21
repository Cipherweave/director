import { describe, expect, it, beforeAll } from 'vitest'
import type * as Workers from './workers'
import type * as Stream from './stream'

let makeChat: typeof Workers.makeChat
let reflect: typeof Stream.reflect
beforeAll(async () => {
  process.env.ORCA_MAP_ROOT ??= '/tmp/director-test/data'
  ;({ makeChat } = await import('./workers'))
  ;({ reflect } = await import('./stream'))
})

const view = () => ({ board: { nodes: [], areas: [] }, draft: false }) as never

describe('a message that went in never keeps saying it was not sent', () => {
  it('clears the line when the agent takes the prompt', () => {
    const n = makeChat('Manager', 'claude', '')
    n.outgoing = { text: 'go on', from: 'You' }
    reflect(view(), n, { screenState: 'unsent' })
    expect(n.line).toBe('Typed but not sent: open Terminal')
    reflect(view(), n, { user: 'go on' })
    expect([n.state, n.line, n.outgoing]).toEqual(['Working', 'Working', undefined])
  })
  it('ignores a late "not sent" once the turn is at work and nothing waits to go', () => {
    const n = makeChat('Manager', 'claude', '')
    reflect(view(), n, { screenState: 'busy' })
    expect(n.state).toBe('Working')
    reflect(view(), n, { screenState: 'unsent' })
    expect([n.state, n.line]).toEqual(['Working', 'Working'])
  })
})
