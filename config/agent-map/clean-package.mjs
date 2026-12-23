import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const evidence = resolve('clean-evidence')
export const build = resolve('clean-package')
export const update = resolve('clean-update')
export const installed = resolve('clean-installed')
const windows = process.platform === 'win32'
export function run(file, args, options = {}) {
  const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, ...options })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(`${file} exited ${result.status}`)
  }
  return result.stdout
}
export function install(env, upgrading = false) {
  const source = upgrading ? update : build
  if (windows) {
    run(join(source, 'packages/Director-Setup-x64.exe'), ['/S'], { env, stdio: 'inherit' })
    // NSIS asks Windows for the known Local AppData folder, which may come from this profile or
    // from the given home: take the one where the installer really put it.
    const places = [
      env.LOCALAPPDATA,
      join(env.USERPROFILE, 'AppData/Local'),
      process.env.LOCALAPPDATA
    ]
    const exe = places.map((p) => join(p, 'Director/app/Director.exe')).find((p) => existsSync(p))
    if (!exe) {
      throw new Error(`Installer did not install Director; looked in ${places.join(', ')}`)
    }
    return exe
  }
  if (process.platform !== 'linux') {
    throw new Error('No native Mac package is implemented')
  }
  mkdirSync(installed, { recursive: true })
  const image = join(installed, 'Director-x64.AppImage')
  cpSync(join(source, 'packages/Director-x64.AppImage'), image)
  run(image, ['--appimage-extract'], { cwd: installed, stdio: 'ignore' })
  const exe = join(installed, 'squashfs-root/director')
  if (!existsSync(exe)) {
    throw new Error('AppImage did not contain Director')
  }
  return exe
}
if (process.argv[2] === 'build') {
  mkdirSync(evidence, { recursive: true })
  for (const [destination, version] of [
    [build, '1.0.0'],
    [update, '1.0.1']
  ]) {
    const packager = process.platform === 'darwin' ? 'package-mac.mjs' : 'package.mjs'
    const result = spawnSync(process.execPath, [`config/agent-map/${packager}`, destination], {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, DIRECTOR_VERSION: version },
      maxBuffer: 32 * 1024 * 1024
    })
    writeFileSync(
      join(evidence, `build-${version}.log`),
      [result.stdout, result.stderr, result.error?.message, `EXIT ${result.status}`]
        .filter(Boolean)
        .join('\n')
    )
    if (result.error || result.status !== 0) {
      throw new Error(`Normal ${version} package build failed; see clean-evidence`)
    }
    writeFileSync(
      join(evidence, `version-${version}.txt`),
      readFileSync(join(destination, 'runtime/resources/app/package.json'))
    )
  }
}
