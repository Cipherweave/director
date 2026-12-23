import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./agent-process-registry', () => ({
  listAgentProcessRoots: () => [{ pid: 9, agentSessionId: 'a' }],
  readAgentProcessChat: () => undefined
}))
const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.restoreAllMocks()
})

it('a list its host no longer renews measures nothing', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const { computer, reportJob } = await import('./map-computer')
  reportJob(9, JSON.stringify({ tasks: 1, processes: [{ pid: 9, memory: 900, cpu: 0 }] }))
  expect((await computer()).agents[0]).toMatchObject({ measured: true, memory: 900 })
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + 13000)
  expect((await computer()).agents[0].measured).toBe(false)
})
