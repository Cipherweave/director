// Usage: node config/agent-map/go.test.mjs
// Our own store for Go: emptied over its limit, never while another run uses it. Go itself is not run.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { testFolder } from './test-folder.mjs'
import { self } from './who-runs.mjs'

const given = join(testFolder('director-go-'), 'go store')
const withStore = (mb, more = '', first = '', folder = given) =>
  spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import fs from 'node:fs'
       import { syncBuiltinESMExports } from 'node:module'
       import { basename, dirname, join } from 'node:path'
       ${first}
       const { goEnv } = await import(${JSON.stringify(new URL('./go.mjs', import.meta.url).href)})
       const { GOCACHE } = goEnv()
       ${more}`
    ],
    {
      env: { ...process.env, CI: '', DIRECTOR_GO_STORE: folder, DIRECTOR_GO_STORE_MB: `${mb}` },
      encoding: 'utf8'
    }
  )
const big = 'fs.writeFileSync(GOCACHE + "/big", Buffer.alloc(3 << 20))'
const begun = withStore(4, `${big}; console.log(GOCACHE)`)
assert.equal(begun.stderr, '')
const store = dirname(begun.stdout.trim())
assert.deepEqual(readdirSync(join(store, 'kept')), ['big'])
// Another build begins while the store is being measured: it notes itself, and nothing is moved.
const another = `
  const read = fs.readdirSync
  fs.readdirSync = (path, ...more) => {
    if (basename(path) === 'kept') {
      fs.writeFileSync(join(dirname(path), 'users/other'), ${JSON.stringify(JSON.stringify(self()))})
    }
    return read(path, ...more)
  }
  syncBuiltinESMExports()`
withStore(2, '', another)
assert.deepEqual(readdirSync(join(store, 'kept')), ['big'])
withStore(2)
assert.deepEqual(readdirSync(join(store, 'kept')), ['big'])
// What a person has in the folder they named is never touched.
writeFileSync(join(given, 'old-mine'), 'x')
// That number now belongs to another program, and a killed run left an old store aside.
writeFileSync(join(store, 'users/other'), JSON.stringify({ ...self(), start: '1' }))
mkdirSync(join(store, 'old-abc/kept'), { recursive: true })
writeFileSync(join(store, 'old-abc/kept/x'), 'x')
if (process.platform === 'win32') {
  rmSync(join(store, 'users/other'))
}
withStore(2, big)
assert.deepEqual(readdirSync(given).sort(), ['director-go-store', 'old-mine'])
assert.deepEqual(readdirSync(store).sort(), ['kept', 'users'])
assert.deepEqual([...readdirSync(join(store, 'kept')), ...readdirSync(join(store, 'users'))], [])
// A folder that cannot be written only warns: here it is a file.
const file = join(given, 'old-mine')
const refused = withStore(2, 'console.log(GOCACHE)', '', file)
assert.equal(refused.status, 0, refused.stderr)
assert.equal(refused.stdout, 'undefined\n')
assert.match(refused.stderr, /cannot be written/)
console.log('The store of Go is emptied over its limit, never under a run that uses it.')
