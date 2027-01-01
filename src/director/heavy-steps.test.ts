import { expect, it } from 'vitest'
import { ownedSteps } from '../main/memory/heavy-steps'
import type { KeeperLine } from '../shared/agent-map/keeper'

it('takes names only from live known builds with an owner', () => {
  const build: KeeperLine = {
    id: 'one',
    kind: 'build',
    state: 'running',
    alive: true,
    checked: true,
    owner: 'caller',
    name: 'npm\ntest\u2028'
  }
  expect(
    ownedSteps({
      at: 1,
      free: {},
      total: {},
      rows: [
        build,
        { ...build, id: 'two', kind: 'agent' },
        { ...build, id: 'three', alive: false },
        { ...build, id: 'four', unsure: true },
        { ...build, id: 'five', owner: undefined }
      ]
    })
  ).toEqual([expect.objectContaining({ name: 'npmtest', owner: 'caller', waiting: false })])
})
