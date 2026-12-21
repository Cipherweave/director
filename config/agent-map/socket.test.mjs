import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import { once } from 'node:events'
import { createRequire } from 'node:module'

const base = mkdtempSync(join(tmpdir(), 'director-auth-'))
const root = join(base, 'data')
mkdirSync(root, { mode: 0o700 })
process.env.ORCA_MAP_ROOT = root
const require = createRequire(import.meta.url)
// The window parts are not used here.
const none = join(base, 'electron.cjs')
writeFileSync(none, 'module.exports = { clipboard: {}, shell: {}, app: {} }')
await build({
  alias: { electron: none },
  entryPoints: ['src/director/sessions.ts', 'src/director/commands.ts'],
  platform: 'node',
  bundle: true,
  outdir: base,
  outExtension: { '.js': '.cjs' }
})
const { sessions, makeChat } = require(join(base, 'sessions.cjs'))
const { serve } = require(join(base, 'commands.cjs'))
const director = makeChat('Director', 'claude', 'haiku')
const board = { nodes: [director], areas: [], run: 'private' }
const host = sessions({ board, available: [] }, () => {})
const path = join(root, 'director.sock')
const server = serve(path, host.execute)
try {
  await once(server, 'listening')
  for (const caller of [undefined, null, '', 'fake']) {
    const socket = connect(path)
    socket.write(
      `${JSON.stringify({
        caller,
        args: [
          'orchestration',
          'worker-start',
          '--force',
          '--agent',
          'claude',
          '--task-title',
          'Wrong',
          '--spec',
          'Blocked'
        ]
      })}\n`
    )
    let result = ''
    for await (const packet of socket) {
      result += packet
    }
    const answer = JSON.parse(result)
    assert.equal(answer.ok, false)
    assert.match(answer.error, /requires a live Director session/)
    assert.equal(board.nodes.length, 1)
  }
  console.log('Rejected missing and invalid socket credentials before launch')
} finally {
  server.close()
}
