import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const CHECK = /^--director-check=[0-9a-f]{32}$/

type Place = {
  windows: boolean
  env: NodeJS.ProcessEnv
  argv: string[]
  home: string
  product: string
  slug: string
}

/**
 * The packaged app's data folder. On Windows a hidden launch (a check or a test copy) never opens
 * the person's own: it gets the check folder it names, or a new one. Elsewhere a test copy has
 * a home of its own.
 */
export function dataRoot({ windows, env, argv, home, product, slug }: Place) {
  const own = join(
    windows ? env.LOCALAPPDATA! : join(home, '.local/share'),
    windows ? product : `${slug}-appimage`,
    'data'
  )
  const hidden = env.ORCA_BACKGROUND_LAUNCH === '1' || argv.includes('--director-mouse-check')
  if (!windows || !hidden) {
    return own
  }
  const named = argv.find((arg) => CHECK.test(arg))
  return join(own, named ? named.slice(2) : `director-check=${randomUUID().replaceAll('-', '')}`)
}
