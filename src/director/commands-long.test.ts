import { afterEach, describe, expect, it } from 'vitest'
import { connect } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serve } from './commands'

let folder = ''
let server: ReturnType<typeof serve> | undefined
afterEach(() => {
  server?.close()
  if (folder) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function ask(path: string, line: string): Promise<string> {
  return new Promise((done) => {
    const socket = connect(path)
    let out = ''
    socket.setEncoding('utf8')
    socket.on('connect', () => socket.write(line))
    socket.on('data', (chunk) => (out += chunk))
    socket.on('error', () => done(out))
    socket.on('close', () => done(out))
  })
}

function start() {
  folder = mkdtempSync(join(tmpdir(), 'dl-'))
  const path = join(folder, 's')
  server = serve(path, async (args) => args.length)
  return new Promise<string>((ready) => server!.on('listening', () => ready(path)))
}

describe('a long request', () => {
  it('gets a clear answer, not a dropped connection', async () => {
    const path = await start()
    const line = `${JSON.stringify({ args: ['worker-start', 'x'.repeat(300 * 1024)] })}\n`
    const reply = JSON.parse(await ask(path, line))
    expect(reply.ok).toBe(false)
    expect(reply.error).toMatch(
      /This request is \d+ KB; the most is 256 KB\. Put the long text in a file/
    )
    const next = JSON.parse(await ask(path, `${JSON.stringify({ args: ['help'] })}\n`))
    expect(next).toEqual({ ok: true, result: 1 })
  })

  it('still works just under the limit', async () => {
    const path = await start()
    const pad = 'x'.repeat(256 * 1024 - 100)
    const reply = JSON.parse(await ask(path, `${JSON.stringify({ args: [pad] })}\n`))
    expect(reply).toEqual({ ok: true, result: 1 })
  })
})
