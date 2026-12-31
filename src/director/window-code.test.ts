import { build } from 'esbuild'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

/** The build of the window refuses such code, but only the build: tests alone would not notice. */
it.each(['app.tsx', 'phone/phone.tsx'])(
  'takes nothing of the main program into the window: %s',
  async (entry) => {
    const { metafile } = await build({
      entryPoints: [resolve('src/director', entry)],
      bundle: true,
      write: false,
      metafile: true,
      outdir: '/window',
      platform: 'node',
      packages: 'external',
      external: ['*.css', '*.woff2', '*.png'],
      alias: { '@': resolve('src/renderer/src') },
      logLevel: 'silent',
      plugins: [
        {
          name: 'files as text',
          setup: (b) =>
            b.onLoad({ filter: /LICENSE|\.md|\.svg/ }, () => ({ contents: 'export default ""' }))
        }
      ]
    })
    const wrong = Object.entries(metafile.inputs).flatMap(([file, { imports }]) =>
      imports
        .filter(({ path, external }) => external && /^(?:node:|electron$|@director\/)/.test(path))
        .map(({ path }) => `${file}: ${path}`)
    )
    expect(Object.keys(metafile.inputs).length).toBeGreaterThan(3)
    expect(wrong).toEqual([])
  }
)
