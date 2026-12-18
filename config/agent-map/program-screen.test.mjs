import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as wait } from 'node:timers/promises'

const outfile = join(mkdtempSync(join(tmpdir(), 'director-screen-')), 'guard.cjs')
await build({
  bundle: true,
  platform: 'node',
  entryPoints: ['src/director/program-screen.ts'],
  outfile
})
const { programScreen } = createRequire(import.meta.url)(outfile)
const writes = []
let state
const guard = programScreen(
  '',
  (e) => {
    state = e.screenState
  },
  (frame) => writes.push(frame),
  () => false,
  () => {}
)
try {
  guard.feed(Buffer.from('────────────\r\n❯ Try "hello"\r\n────────────\r\ncustom footer'))
  guard.event('SessionStart')
  await wait(2200)
  assert.equal(state, 'ready')
  guard.event('PermissionRequest')
  guard.event('idle_prompt')
  await wait(2200)
  assert.throws(() => guard.ask('Message from Manager'))
  assert.equal(state, 'waiting')
  assert.deepEqual(writes, [])
  console.log('Permission stays pending across idle_prompt. No manager bytes written.')
} finally {
  guard.close()
}
