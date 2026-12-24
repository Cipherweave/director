import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { customizeDmg } from 'dmg-builder/out/dmgUtil.js'

const reachedNativeBuild = new Error('Reached native DMG build')
const mocks = vi.hoisted(() => ({ build: vi.fn(), exec: vi.fn() }))
vi.mock('electron-builder', () => ({
  build: mocks.build,
  Platform: { MAC: { createTarget: () => [] } },
  Arch: { x64: 1, arm64: 3 }
}))
vi.mock('node:child_process', () => ({ execFileSync: mocks.exec }))
// Nothing is built here, so there is nothing to collect in a folder of the run.
vi.mock('../../config/agent-map/test-folder.mjs', () => ({ runFolder: vi.fn() }))

const work = mkdtempSync(join(tmpdir(), 'director-package-'))
afterEach(() => {
  vi.unstubAllGlobals()
  rmSync(work, { recursive: true, force: true })
})

test('the opening note passes the DMG builder workspace boundary', async () => {
  const dest = join(work, 'build')
  vi.stubGlobal('process', {
    ...process,
    platform: 'darwin',
    // Go is not run here, so it needs no store.
    env: { ...process.env, CI: '1' },
    argv: [process.execPath, 'package-mac.mjs', dest]
  })
  mocks.exec.mockImplementation(() => {
    mkdirSync(join(dest, 'runtime/resources/app'), { recursive: true })
  })
  mocks.build.mockImplementation(async ({ projectDir, config }) => {
    const note = config.dmg.contents.find((item: { path?: string }) => item.path?.endsWith('.txt'))
    expect(note).toBeDefined()
    await expect(
      customizeDmg({
        appPath: join(config.directories.output, 'mac/Director.app'),
        artifactPath: join(config.directories.output, 'Director.dmg'),
        volumeName: 'Director',
        specification: config.dmg,
        packager: {
          info: { getWorkspaceRoot: async () => projectDir },
          getResource: async () => null,
          getTempFile: async () => {
            throw reachedNativeBuild
          }
        }
      } as unknown as Parameters<typeof customizeDmg>[0])
    ).rejects.toBe(reachedNativeBuild)
    mkdirSync(config.directories.output, { recursive: true })
    writeFileSync(
      join(config.directories.output, `Director-${process.arch === 'arm64' ? 'arm64' : 'x64'}.dmg`),
      ''
    )
  })
  await import(join(__dirname, '../../config/agent-map/package-mac.mjs'))
  expect(mocks.build).toHaveBeenCalledOnce()
})
