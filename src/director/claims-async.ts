import { realpath, readlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { hostPath, normal } from './claims'
import { locating } from './claim-locate'

export async function locateAsync(text: string, folder: string) {
  const steps = locating(text, folder, homedir(), normal)
  let step = steps.next()
  while (!step.done) {
    const { kind, path } = step.value
    const found = await (
      kind === 'real' ? realpath(hostPath(path)) : readlink(hostPath(path))
    ).catch(() => undefined)
    step = steps.next(found)
  }
  return step.value
}
