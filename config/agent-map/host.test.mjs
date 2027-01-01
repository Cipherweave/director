// The process owner says which program it started and, exactly once, how it ended, and it never
// starts a second program on a chat that is open.
// Usage: node config/agent-map/host.test.mjs <path to the Linux or Mac director helper>
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { testFolder } from './test-folder.mjs'

const helper = process.argv[2]
assert.ok(helper, 'Give the path of the Linux helper.')
const dir = testFolder('director-host-')
const mac = process.platform === 'darwin'
const alive = (pid) => {
  if (mac) {
    const { stdout } = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
    return !!stdout.trim() && !stdout.startsWith('Z')
  }
  try {
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)[0] !== 'Z'
  } catch {
    return false
  }
}
const all = new Set()
function host(script, { mode = 'session', chat = ['--session-id', randomUUID()] } = {}) {
  const child = spawn(helper, ['--host', mode, '/bin/bash', '-c', script, 'program', ...chat], {
    env: { PATH: process.env.PATH, HOME: dir, DIRECTOR_SOCKET: join(dir, 'director.sock') },
    stdio: ['pipe', 'ignore', 'pipe']
  })
  all.add(child)
  if (mode === 'interactive') {
    child.stdin.write('{"Rows":24,"Cols":80}\n') // Else it waits 1.5 s for the terminal's size.
  }
  const h = { child, lines: [], at: {} }
  // 'close' comes after the last line was read, so a line that arrives late still counts.
  h.over = new Promise((r) =>
    child.once('close', (code) => {
      h.at.close = Date.now()
      all.delete(child)
      r(code)
    })
  )
  createInterface({ input: child.stderr }).on('line', (line) => {
    const report = line.startsWith('{') ? JSON.parse(line) : { text: line }
    h.lines.push(report)
    for (const k of Object.keys(report)) {
      h.at[k] ??= Date.now()
    }
  })
  h.all = (k) => h.lines.filter((l) => k in l).map((l) => l[k])
  // Long, for a slow computer: a program that is refused never gets this line, however long we wait.
  h.started = async (ms = 30000) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(20)) {
      if (h.all('program').length) {
        return h.all('program')[0]
      }
    }
    throw new Error(`no program line: ${JSON.stringify(h.lines)}`)
  }
  return h
}
const cases = {
  async 'the program is named once, with the start time the process list uses'() {
    for (const mode of ['session', 'interactive']) {
      const h = host('sleep 30 & wait', { mode })
      const program = await h.started()
      if (!mac) {
        const stat = readFileSync(`/proc/${program.pid}/stat`, 'utf8').split(') ').at(-1).split(' ')
        assert.equal(program.start, Number(stat[19]), mode)
      }
      await wait(1000)
      if (mac) {
        const ps = spawnSync('ps', ['-o', 'lstart=', '-p', String(program.pid)], {
          encoding: 'utf8',
          env: { LC_ALL: 'C' }
        })
        assert.equal(Math.floor(program.start / 1e6), Date.parse(ps.stdout) / 1000, mode)
      }
      assert.equal(h.all('program').length, 1, mode)
      assert.deepEqual(h.all('ended'), [], mode)
      assert.ok(h.all('tasks').length, 'the tasks line is still there')
      h.child.stdin.end()
      await h.over
    }
  },
  async 'an end by itself gives its code, once, also for one that ends at once'() {
    for (const [script, code] of [
      ['exit 0', 0],
      ['sleep 0.6; exit 7', 7]
    ]) {
      for (const mode of ['session', 'interactive']) {
        const h = host(script, { mode })
        await h.over
        assert.deepEqual(h.all('ended'), [{ code }], `${mode}: ${script}`)
        assert.equal(h.all('program').length, 1)
        assert.ok(h.all('program')[0].start > 0, 'its start time, though it is gone already')
      }
    }
  },
  async 'kill -9 gives the signal at once, before its left over tasks are cleared'() {
    // The left over task ignores the polite stop, so clearing it takes more than a second.
    const h = host(`(trap '' TERM; while :; do sleep 0.1; done) & sleep 60`)
    const { pid } = await h.started()
    await wait(500)
    const killed = Date.now()
    process.kill(pid, 'SIGKILL')
    await h.over
    assert.deepEqual(h.all('ended'), [{ signal: 'KILL' }])
    assert.ok(h.at.ended - killed < 5000, `told after ${h.at.ended - killed} ms`)
    assert.ok(h.at.close - h.at.ended > 500, 'told before the clearing')
  },
  async 'a stop by the app gives one end line too, whatever the program does with it'() {
    for (const [script, ended] of [
      ['exec sleep 60', { signal: 'TERM' }],
      [`trap 'exit 4' TERM; while :; do sleep 0.1; done`, { code: 4 }],
      [`trap '' TERM; while :; do sleep 0.1; done`, { signal: 'KILL' }]
    ]) {
      const h = host(script)
      await h.started()
      await wait(300)
      h.child.stdin.end()
      await h.over
      assert.deepEqual(h.all('ended'), [ended], `${script}\n${h.all('text').join('\n')}`)
    }
  },
  async 'a second program on an open chat is refused in plain words and never runs'() {
    const id = randomUUID()
    const first = host('sleep 60', { chat: ['--session-id', id] })
    await first.started()
    for (const [mode, chat] of [
      ['interactive', ['--resume', id]],
      ['session', ['resume', id.toUpperCase()]]
    ]) {
      const ran = join(dir, randomUUID())
      const second = host(`touch '${ran}'; sleep 60`, { mode, chat })
      assert.equal(await second.over, 3)
      assert.deepEqual(second.all('text'), [
        'This chat is already open in another program, so it was not started a second time.'
      ])
      assert.deepEqual([second.all('program'), second.all('ended')], [[], []])
      assert.ok(!existsSync(ran), 'it ran')
    }
    const other = host('sleep 60')
    await other.started()
    assert.deepEqual(first.all('ended'), [], 'the first goes on')
    other.child.stdin.end()
    first.child.stdin.end()
    await Promise.all([first.over, other.over])
  },
  async 'after /clear the new conversation is taken and the old one is free'() {
    const [was, now] = [randomUUID(), randomUUID()]
    const first = host('sleep 60', { mode: 'interactive', chat: ['--session-id', was] })
    await first.started()
    first.child.stdin.write(`${JSON.stringify({ chat: now })}\n`)
    await wait(300)
    assert.equal(await host('sleep 60', { chat: ['--resume', now] }).over, 3)
    const old = host('sleep 60', { chat: ['--resume', was] })
    await old.started()
    assert.deepEqual(first.all('ended'), [], 'the first goes on')
    old.child.stdin.end()
    first.child.stdin.end()
    await Promise.all([first.over, old.over])
  },
  async 'a restart waits for the one that is stopping'() {
    const chat = ['--resume', randomUUID()]
    const first = host(`trap '' TERM; while :; do sleep 0.1; done`, { chat })
    const { pid } = await first.started()
    await wait(300)
    first.child.stdin.end()
    const second = host('sleep 60', { chat })
    await second.started()
    assert.ok(!alive(pid), 'the first was gone')
    second.child.stdin.end()
    await Promise.all([first.over, second.over])
  },
  async 'kill -9 of the owner: its program ends too, no end line, and the chat is free at once'() {
    for (const mode of ['session', 'interactive']) {
      const chat = ['--session-id', randomUUID()]
      const first = host(`trap '' HUP TERM; while :; do sleep 0.1; done`, { mode, chat })
      const { pid } = await first.started()
      await wait(300)
      first.child.kill('SIGKILL')
      await first.over
      assert.deepEqual(first.all('ended'), [])
      const second = host('sleep 60', { mode, chat })
      await second.started()
      assert.ok(!alive(pid), 'the program outlived its owner')
      second.child.stdin.end()
      await second.over
    }
  },
  async 'a folder that cannot hold the lock does not keep a chat from starting'() {
    writeFileSync(join(dir, 'file'), '')
    const child = spawn(
      helper,
      ['--host', 'session', '/bin/bash', '-c', 'exit 5', 'program', '--resume', randomUUID()],
      { env: { HOME: dir, DIRECTOR_DATA: join(dir, 'file') }, stdio: ['pipe', 'ignore', 'pipe'] }
    )
    let said = ''
    child.stderr.on('data', (d) => (said += d))
    await new Promise((r) => child.once('close', r))
    assert.match(said, /could not be locked/)
    assert.match(said, /"ended":\{"code":5\}/)
  }
}
try {
  for (const [name, run] of Object.entries(cases)) {
    await run()
    console.log(`PASS ${name}`)
  }
} finally {
  all.forEach((c) => c.kill('SIGKILL'))
}
