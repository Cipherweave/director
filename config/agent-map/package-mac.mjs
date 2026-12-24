// Builds the Mac download for this computer's own processor: node config/agent-map/package-mac.mjs <new folder>
// The app is only signed for itself:
// it runs, but Gatekeeper asks the person to allow it once.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build, Platform, Arch } from 'electron-builder'
import { goEnv } from './go.mjs'
import { runFolder } from './test-folder.mjs'

if (process.platform !== 'darwin') {
  throw new Error('Build the Mac download on a Mac.')
}
const dest = resolve(process.argv[2])
const version = process.env.DIRECTOR_VERSION ?? '1.0.0'
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  throw new Error('Use a version like 1.0.0')
}
if (existsSync(dest)) {
  throw new Error('Choose a new output folder')
}
runFolder()
const projectDir = join(dest, 'runtime/resources/app')
const output = join(dest, 'packages')
const run = (file, args, options) => execFileSync(file, args, { stdio: 'inherit', ...options })
run(process.execPath, ['config/agent-map/build.mjs', dest, '--portable', version])
copyFileSync('config/agent-map/host/NOTICE.txt', join(projectDir, 'NOTICE.txt'))
mkdirSync(join(projectDir, 'bin'))
run(
  'go',
  [
    'build',
    '-mod=readonly',
    '-buildvcs=false',
    '-trimpath',
    '-ldflags=-s -w',
    '-o',
    join(projectDir, 'bin/director'),
    '.'
  ],
  {
    cwd: resolve('config/agent-map/host'),
    env: { ...process.env, ...goEnv(), CGO_ENABLED: '1', MACOSX_DEPLOYMENT_TARGET: '12.0' }
  }
)
const opening = join(projectDir, 'Open Director.txt')
writeFileSync(opening, 'Drag Director to Applications, then open it.\nDirector is signed only for itself and has not been checked by Apple.\nIf macOS blocks it and you trust this download, try opening Director once, then go to System Settings > Privacy & Security > Open Anyway and confirm Open.\nhttps://support.apple.com/en-us/102445\n')
const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
const files = (what) => `A program you run in Director wants to use files in your ${what}.`
await build({
  projectDir,
  publish: 'never',
  targets: Platform.MAC.createTarget('dmg', Arch[arch]),
  config: {
    appId: 'io.github.cipherweave.director',
    productName: 'Director',
    electronVersion: JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version,
    directories: { output },
    asar: false,
    npmRebuild: false,
    files: ['**/*'],
    mac: {
      category: 'public.app-category.developer-tools',
      icon: resolve('config/agent-map/icons/1024x1024.png'),
      artifactName: `Director-${arch}.dmg`,
      // "-" signs for this app alone. The hardened runtime needs one team on every part.
      identity: '-',
      hardenedRuntime: false,
      notarize: false,
      extendInfo: {
        // Agents work while the person is elsewhere: App Nap would slow every timer then.
        LSAppNapIsDisabled: true,
        NSDesktopFolderUsageDescription: files('Desktop folder'),
        NSDocumentsFolderUsageDescription: files('Documents folder'),
        NSDownloadsFolderUsageDescription: files('Downloads folder'),
        NSRemovableVolumesUsageDescription: files('removable disk'),
        NSNetworkVolumesUsageDescription: files('network disk')
      }
    },
    dmg: {
      sign: false,
      title: 'Director',
      contents: [
        { x: 130, y: 220, type: 'file' },
        { x: 410, y: 220, type: 'link', path: '/Applications' },
        { x: 270, y: 360, type: 'file', path: opening }
      ]
    }
  }
})
if (!existsSync(join(output, `Director-${arch}.dmg`))) {
  throw new Error('The Mac download was not made')
}
console.log('Signed only for itself; not notarised by Apple.')
