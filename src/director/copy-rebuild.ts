// Which of the files git ignores in an old copy can be made again, so that they do not keep it: a
// link named node_modules, and what the tools named here write, file by file. With a real
// node_modules the copy stays: a change by hand would not show in it. Every doubt keeps.
import { readFile } from 'node:fs/promises'
import { quotePosixShell as q } from '../shared/shell/launch/shell-argument-quoting'
import { hostPath } from './claims'
import { askThere } from './git-run'

const PYTHON = '__pycache__'
const TYPES = '.cache/typecheck'
/** Folders of tools, and every file each tool writes in its own. Any other file in them may be a person's. */
const CACHES: Record<string, RegExp> = {
  [PYTHON]: /^[^./]+\.cpython-\d+(?:-pytest-[\w.]+|\.opt-[12])?\.pyc$/,
  '.pytest_cache':
    /^(?:README\.md|CACHEDIR\.TAG|\.gitignore|v\/cache\/(?:lastfailed|nodeids|stepwise))$/,
  '.vite':
    /^(?:deps(?:_\w+)?\/(?:[^/]+\.(?:js|js\.map|css)|_metadata\.json|package\.json)|vitest\/(?:CACHEDIR\.TAG|[^/]+\/results\.json))$/,
  // Written only by config/scripts/typecheck of this project: the tsconfig's name and a number.
  [TYPES]: /^tsrs\/[^/]+\/tsconfig[\w.-]*-[0-9a-f]{12}\.tsbuildinfo$/
}
const FOLDER =
  /^(?:.*?\/)??(?:__pycache__|\.pytest_cache|\.vite|\.cache\/typecheck|node_modules)(?=\/|$)/
const FILE = /(?:^|\/)(?:\.eslintcache|[^/]*\.tsbuildinfo)$/

/** Is it what TypeScript or eslint writes, and not only named so? */
async function written(path: string) {
  const said = JSON.parse(await readFile(hostPath(path), 'utf8'))
  if (path.endsWith('.eslintcache')) {
    return Array.isArray(said) && said.some((part) => typeof part?.hashOfConfig === 'string')
  }
  const infos = (said.program ?? said).fileInfos
  return typeof said.version === 'string' && !!infos && typeof infos === 'object'
}

/** Of what git ignores in the copy, what cannot surely be made again. */
export async function notRebuildable(folder: string, ignored: string[]) {
  const all = [...new Set(ignored.map((path) => FOLDER.exec(path)?.[0] ?? path))]
  const cacheOf = (top: string) =>
    Object.keys(CACHES).find((name) => top === name || top.endsWith(`/${name}`))
  const isLink = (top: string) => /(?:^|\/)node_modules$/.test(top)
  const known = all.filter((top) => cacheOf(top) || isLink(top) || FILE.test(top))
  if (!known.length) {
    return all
  }
  const list = (paths: string[]) => paths.map((path) => q(`./${path}`)).join(' ')
  // Of installed packages only what the name itself is. Beside each cache of Python: the scripts.
  const packages = known.filter(isLink)
  const caches = known.filter((top) => !isLink(top))
  const scripts = caches.filter((top) => cacheOf(top) === PYTHON).map((top) => `${top}/..`)
  const ask = [
    packages.length && `find ${list(packages)} -maxdepth 0 -printf '%y %p\\0'`,
    caches.length && `find ${list(caches)} ! -type d -printf '%y %p\\0'`,
    scripts.length && `find ${list(scripts)} -maxdepth 1 -type f -name '*.py' -printf 's %p\\0'`
  ]
  const said = await askThere(folder, ask.filter(Boolean).join(' && '))
  if (said === undefined) {
    return all
  }
  const rows = said.split('\0').filter(Boolean)
  const there = new Set(rows)
  const left = all.filter((top) => !known.includes(top))
  left.push(...packages.filter((top) => !there.has(`l ./${top}`)))
  for (const row of rows.filter((r) => !r.startsWith('s '))) {
    const path = row.slice(4)
    const top = FOLDER.exec(path)?.[0] ?? path
    const cache = cacheOf(top)
    if (isLink(top)) {
      continue
    }
    const name = path.slice(top.length + 1)
    const fits =
      row.startsWith('f ') &&
      (cache ? CACHES[cache].test(name) : FILE.test(path)) &&
      (cache !== PYTHON || there.has(`s ./${top}/../${name.split('.')[0]}.py`)) &&
      (!FILE.test(path) || (await written(`${folder}/${path}`).catch(() => false)))
    if (!fits) {
      left.push(path)
    }
  }
  return left
}
