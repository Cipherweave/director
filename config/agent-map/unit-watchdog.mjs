// The macOS job installs Node before running this. The watchdog stays outside Vitest.
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [seconds, ...files] = process.argv.slice(2)
const limit = Number(seconds) * 1000
if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 2 ** 31 - 1) {
  throw new Error('Give the unit test time limit in seconds')
}

const folder = mkdtempSync(join(tmpdir(), 'director-unit-'))
const journal = join(folder, 'files')
writeFileSync(journal, '')
const child = spawn(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    '--config',
    'config/agent-map/vitest.config.mjs',
    ...files
  ],
  {
    detached: true,
    stdio: 'inherit',
    env: { ...process.env, VITEST_UNIT_JOURNAL: journal }
  }
)

function kill(pid) {
  try {
    process.kill(pid, 'SIGKILL')
  } catch (error) {
    // A Mac answers EPERM for a group whose programs have just ended.
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error
  }
}

function killRun(pid) {
  try {
    // Include descendants that made their own process group. Only inspect process IDs.
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], {
      encoding: 'utf8',
      timeout: 2000
    })
    const children = new Map()
    for (const row of rows.trim().split('\n')) {
      const [id, parent, group] = row.trim().split(/\s+/).map(Number)
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push({ id, group })
    }
    const descendants = [...(children.get(pid) ?? [])]
    for (const entry of descendants) descendants.push(...(children.get(entry.id) ?? []))
    for (const entry of descendants.reverse()) {
      if (entry.group !== pid) kill(entry.id)
    }
  } finally {
    // The Vitest parent, its fork workers, and children in their group.
    kill(-pid)
  }
}

let timedOut = false
const timer = setTimeout(() => {
  timedOut = true
  try {
    const active = new Set()
    for (const line of readFileSync(journal, 'utf8').trim().split('\n').filter(Boolean)) {
      const [event, file] = JSON.parse(line)
      if (event === 'start') active.add(file)
      else active.delete(file)
    }
    console.error(`Director unit tests exceeded ${seconds}s. Files started but unfinished:`)
    for (const file of active) console.error(`  ${file}`)
    if (!active.size) console.error('  (none recorded)')
  } finally {
    if (child.pid) killRun(child.pid)
  }
}, limit)

child.on('error', (error) => console.error(error))
child.on('close', (code) => {
  clearTimeout(timer)
  rmSync(folder, { recursive: true, force: true })
  process.exitCode = timedOut ? 124 : (code ?? 1)
})
