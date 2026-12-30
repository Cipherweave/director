import { join } from 'node:path'
import { spawnProcess } from '@director/process-host'
import type { Program } from './shared'

export function launchStaged(
  folder: string,
  agent: Program,
  args: readonly string[],
  mode: 'session' | 'list' | 'pty' | 'auth' | 'interactive',
  token?: string,
  socket?: string,
  extra: NodeJS.ProcessEnv = {}
) {
  const env = process.env
  const root = env.DIRECTOR_MAP_ROOT!
  const bin = join(root, '../bin')
  const file = join(root, 'programs', agent)
  const spec =
    mode === 'interactive'
      ? { program: join(bin, 'shell-host'), args: ['--host', 'interactive', file, ...args] }
      : mode === 'session'
        ? { program: '/usr/bin/python3', args: ['-I', join(bin, 'supervise.py'), file, ...args] }
        : mode === 'pty'
          ? {
              program: '/usr/bin/script',
              args: [
                '-qefc',
                'stty rows 90 cols 150; exec "$DIRECTOR_MAP_ROOT/programs/claude"',
                '/dev/null'
              ]
            }
          : { program: file, args }
  return spawnProcess({
    ...spec,
    cwd: folder,
    env: {
      ...env,
      ...extra,
      DIRECTOR_CALLER: token,
      DIRECTOR_SOCKET: socket,
      DIRECTOR_DATA: root,
      ...(mode === 'pty' || mode === 'interactive'
        ? { SHELL: '/bin/sh', TERM: 'xterm-256color' }
        : {})
    },
    stdio: mode === 'session' ? ['pipe', 'pipe', 'pipe', 'pipe'] : 'pipe'
  })
}
