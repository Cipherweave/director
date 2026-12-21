import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { serve } from './commands'

it.each([true, false])(
  'settles every report in one socket reply exactly once, success=%s',
  async (success) => {
    const dir = mkdtempSync(join(tmpdir(), 'hook-receipts-'))
    const path = join(dir, 's')
    const receipts: [string, boolean][] = []
    let finish!: () => void
    const settled = new Promise<void>((resolve) => {
      finish = resolve
    })
    const server = serve(path, async (_args, _caller, delivered) => {
      delivered((sent) => receipts.push(['background', sent]))
      delivered((sent) => {
        receipts.push(['team', sent])
        finish()
      })
      if (!success) {
        throw new Error('No reply')
      }
      return 'Both reports'
    })
    try {
      await once(server, 'listening')
      const client = createConnection(path)
      client.setEncoding('utf8')
      let reply = ''
      client.on('data', (data) => {
        reply += data
      })
      client.write(`${JSON.stringify({ args: ['--director-hook'] })}\n`)
      await once(client, 'close')
      await settled
      expect(JSON.parse(reply).ok).toBe(success)
      expect(receipts).toEqual([
        ['background', success],
        ['team', success]
      ])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
