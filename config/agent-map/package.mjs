import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import {
  rmSync,
  writeFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync
} from 'node:fs'
import { join, resolve, relative } from 'node:path'
import { build, Platform, Arch } from 'electron-builder'
import { buildAround, finishPart, requireRoom } from './build-room.mjs'
import { goEnv } from './go.mjs'
import { runFolder } from './test-folder.mjs'

requireRoom()

const dev = process.argv.includes('--dev')
const product = dev ? 'Director Dev' : 'Director'
const slug = dev ? 'director-dev' : 'director'
const iconsDir = dev ? 'config/agent-map/icons-dev' : 'config/agent-map/icons'
const cross = process.platform === 'linux' && process.argv.includes('--windows-dist')
const windows = process.platform === 'win32' || cross
if (process.arch !== 'x64' || (!windows && process.platform !== 'linux')) {
  throw new Error('Build Director on x64 Windows or Linux.')
}
const dest = resolve(process.argv[2])
const unpacked = process.argv.includes('--dir')
const version = process.env.DIRECTOR_VERSION ?? '1.0.0'
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  throw new Error('Use a version like 1.0.0')
}
if (existsSync(dest)) {
  throw new Error('Choose a new output folder')
}
buildAround(dest)
runFolder()
// A build that failed or was stopped is of no use, and nobody else has written to it.
let made = false
process.once('exit', () => {
  if (!made) {
    rmSync(dest, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
    console.error(`This build was not finished, so ${dest} was removed.`)
  }
})
const projectDir = join(dest, 'runtime/resources/app')
const output = join(dest, 'packages')
const run = (file, args, options) =>
  execFileSync(file, args, { stdio: 'inherit', windowsHide: true, ...options })
run(process.execPath, [
  'config/agent-map/build.mjs',
  dest,
  '--portable',
  version,
  ...(dev ? ['--dev'] : [])
])
copyFileSync('config/agent-map/host/NOTICE.txt', join(projectDir, 'NOTICE.txt'))
for (const os of windows ? ['windows', 'linux'] : ['linux']) {
  const dir = join(projectDir, 'bin', windows && os === 'linux' ? 'ubuntu' : '')
  mkdirSync(dir, { recursive: true })
  run(
    'go',
    [
      'build',
      '-mod=readonly',
      '-buildvcs=false',
      '-trimpath',
      '-ldflags=-s -w',
      '-o',
      join(dir, os === 'windows' ? 'director.exe' : 'director'),
      '.'
    ],
    {
      cwd: resolve('config/agent-map/host'),
      env: { ...process.env, ...goEnv(), GOOS: os, GOARCH: 'amd64', CGO_ENABLED: '0' }
    }
  )
}
if (windows) {
  run(cross ? 'x86_64-w64-mingw32-gcc' : 'gcc', [
    '-std=c11',
    '-Wall',
    '-Werror',
    '-O2',
    '-s',
    '-municode',
    '-mwindows',
    '-static-libgcc',
    'config/agent-map/close-for-update.c',
    '-o',
    join(dest, 'close-for-update.exe'),
    '-lshell32',
    '-luser32'
  ])
}
const electronDist = realpathSync(
  cross ? process.argv[process.argv.indexOf('--windows-dist') + 1] : 'node_modules/electron/dist'
)
await build({
  projectDir,
  publish: 'never',
  targets: (windows ? Platform.WINDOWS : Platform.LINUX).createTarget(
    windows || unpacked ? 'dir' : 'AppImage',
    Arch.x64
  ),
  config: {
    appId: `io.github.cipherweave.${slug}`,
    extraMetadata: windows ? {} : { desktopName: `${slug}.desktop` },
    productName: product,
    electronDist,
    electronVersion: readFileSync(join(electronDist, 'version'), 'utf8').trim(),
    directories: { output },
    asar: false,
    npmRebuild: false,
    toolsets: { appimage: '1.0.3' },
    files: ['**/*'],
    linux: {
      category: 'Development',
      icon: resolve(iconsDir),
      executableName: slug,
      artifactName: `${product}-x64.AppImage`
    },
    win: { signAndEditExecutable: false }
  }
})
if (windows) {
  const require = createRequire(import.meta.url)
  const builder = createRequire(
    require.resolve('app-builder-lib', { paths: [require.resolve('electron-builder')] })
  )
  const { NtExecutable, NtExecutableResource, Resource, Data } = builder('resedit')
  const path = join(output, 'win-unpacked', `${product}.exe`)
  const exe = NtExecutable.from(readFileSync(path), { ignoreCert: true })
  const res = NtExecutableResource.from(exe)
  const icons = Data.IconFile.from(readFileSync(resolve(iconsDir, 'director.ico'))).icons.map(
    (i) => i.data
  )
  const groups = Resource.IconGroupEntry.fromEntries(res.entries)
  if (!groups.length) {
    throw new Error('Missing executable icon')
  }
  for (const group of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(res.entries, group.id, group.lang, icons)
  }
  res.outputResource(exe)
  writeFileSync(path, Buffer.from(exe.generate()))
}
if (windows && !unpacked) {
  const base = join(output, 'win-unpacked')
  const files = readdirSync(base, { recursive: true, withFileTypes: true })
  const remove = files
    .map((entry) => {
      const name = relative(base, join(entry.parentPath, entry.name)).replaceAll('/', '\\')
      if (/["$\r\n]/.test(name) || !(entry.isDirectory() || entry.isFile())) {
        throw new Error('Unexpected Windows bundle entry')
      }
      return { name, folder: entry.isDirectory() }
    })
    .filter((entry) => entry.name !== `${product}.exe`)
    .sort((a, b) => Number(a.folder) - Number(b.folder) || b.name.length - a.name.length)
    .map(({ name, folder }) => `${folder ? 'RMDir' : 'Delete'} "$INSTDIR\\app\\${name}"`)
  writeFileSync(join(output, 'remove-files.nsh'), `${remove.join('\n')}\n`)
  const compiler = cross
    ? 'makensis'
    : join(process.env['ProgramFiles(x86)'], 'NSIS', 'makensis.exe')
  const flag = cross ? '-' : '/'
  run(compiler, [
    `${flag}V2`,
    ...(dev ? [`${flag}DDEV`] : []),
    `${flag}DOUT=${output}`,
    `${flag}DVERSION=${version}`,
    resolve('config/agent-map/director.nsi')
  ])
}
const file = unpacked
  ? windows
    ? `win-unpacked/${product}.exe`
    : `linux-unpacked/${slug}`
  : windows
    ? `${product}-Setup-x64.exe`
    : `${product}-x64.AppImage`
if (!existsSync(join(output, file))) {
  throw new Error(`Missing ${file}`)
}
made = true
// The clean-up runs here, where the space is used, and never in the app. CI computers are thrown away.
if (!process.env.CI && !unpacked) {
  finishPart(dest, JSON.parse(readFileSync(join(projectDir, 'build.json'), 'utf8')).commit)
}
