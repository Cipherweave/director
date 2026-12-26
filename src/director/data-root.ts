import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const CHECK = /^--director-check=[0-9a-f]{32}$/

type Place = {
  windows: boolean
  mac?: boolean
  env: NodeJS.ProcessEnv
  argv: string[]
  home: string
  product: string
  slug: string
}

/** A check or a test copy, never seen. The second name is from before version 1.4.0. */
export const hiddenLaunch = (env: NodeJS.ProcessEnv = process.env) =>
  env.DIRECTOR_BACKGROUND_LAUNCH === '1' || env.ORCA_BACKGROUND_LAUNCH === '1'

/** The folder in which the data folder of each channel is. */
export function dataBase({ windows, mac, env, home }: Omit<Place, 'argv' | 'product' | 'slug'>) {
  return windows
    ? env.LOCALAPPDATA!
    : join(home, mac ? 'Library/Application Support' : '.local/share')
}

/**
 * The packaged app's data folder. On Windows a hidden launch (a check or a test copy) never opens
 * the person's own: it gets the check folder it names, or a new one. Elsewhere a test copy has
 * a home of its own.
 */
export function dataRoot({ windows, mac, env, argv, home, product, slug }: Place) {
  const own = join(
    dataBase({ windows, mac, env, home }),
    windows || mac ? product : `${slug}-appimage`,
    'data'
  )
  const hidden = hiddenLaunch(env) || argv.includes('--director-mouse-check')
  if (!windows || !hidden) {
    return own
  }
  const named = argv.find((arg) => CHECK.test(arg))
  return join(own, named ? named.slice(2) : `director-check=${randomUUID().replaceAll('-', '')}`)
}
