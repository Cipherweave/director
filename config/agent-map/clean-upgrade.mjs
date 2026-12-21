import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { install, run, update } from './clean-package.mjs'

export async function upgrade({ env, exe, data, saved, close, note }) {
  if (process.platform === 'win32') {
    install(env, true)
    const escaped = exe.replaceAll("'", "''")
    const pids = run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `@(Get-Process | Where-Object { $_.Path -eq '${escaped}' }).Id | ConvertTo-Json -Compress`
      ],
      { env }
    )
    const live = JSON.parse(pids || '[]')
    assert(
      Array.isArray(live) ? live.length > 0 : live > 0,
      'Windows installer must relaunch its own updated app'
    )
    run(join(update, 'close-for-update.exe'), [exe], { env })
    const after = JSON.parse(readFileSync(join(data, 'director.json'), 'utf8')).board.nodes[0]
    assert.equal(after.id, saved.id)
    assert.equal(after.conversation, saved.conversation)
    assert(after.messages.some((m) => m.text === saved.prompt))
    assert(after.messages.some((m) => !m.typed && m.text === 'DIRECTOR_DEMO_OK'))
    note(
      'PASS Windows installer closes the running app, installs 1.0.1 and automatically relaunches with the same saved chat'
    )
  } else {
    await close()
    install(env, true)
  }
}
