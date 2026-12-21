import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { createServer } from 'node:net'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const win = process.platform === 'win32'
const cli = resolve(process.argv[2])
const socket = win ? `\\\\.\\pipe\\director-${randomUUID()}` : join(tmpdir(), randomUUID())
const caller = randomUUID()
const server = createServer((c) => {
  createInterface({ input: c }).once('line', (line) => {
    assert.deepEqual(JSON.parse(line), { args: ['ping'], caller })
    c.end(JSON.stringify({ ok: true, result: 'connected' }))
  })
})
server.listen(socket)
await once(server, 'listening')
const timeout = setTimeout(() => {
  throw new Error('Provider tree did not close')
}, 15000)
const host = spawn(
  cli,
  [
    '--host',
    'session',
    process.execPath,
    '-e',
    `
 const {execFileSync,spawn}=require('node:child_process')
 if(execFileSync(process.env.DIRECTOR_CLI,['ping'],{windowsHide:true,encoding:'utf8'}).trim()!=='"connected"')process.exit(2)
 const c=spawn(process.execPath,['-e','setInterval(()=>{},10000)'],{windowsHide:true,stdio:'ignore'})
 console.log(c.pid)
 setInterval(()=>{},10000)
`
  ],
  {
    windowsHide: true,
    env: { ...process.env, DIRECTOR_SOCKET: socket, DIRECTOR_CALLER: caller, DIRECTOR_CLI: cli }
  }
)
try {
  const exit = once(host, 'exit')
  const tree = createInterface({ input: host.stderr })
  const pid = Number((await once(createInterface({ input: host.stdout }), 'line'))[0])
  assert.ok(pid > 1)
  for await (const line of tree) {
    const status = JSON.parse(line)
    // Both helpers report an object; a bare count is the form older Linux helpers wrote.
    if ((typeof status === 'number' ? status : status.tasks) > 0) {
      if (win) {
        assert.ok(status.processes.some((r) => r.pid === pid && r.memory > 0))
      }
      break
    }
  }
  host.stdin.end()
  assert.equal((await exit)[0], 0)
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  console.log('Private command reached local server. Child counted and stopped.')
} finally {
  clearTimeout(timeout)
  host.kill()
  server.close()
}
