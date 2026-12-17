import { build as bundle } from 'esbuild'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { resolve } from 'node:path'
import { writeFileSync, copyFileSync } from 'node:fs'
const outdir = resolve(process.argv[2], 'runtime/resources/app')
const graph = await bundle({
  metafile: true,
  entryPoints: ['src/director/main.ts', 'src/director/preload.ts', 'src/director/cli.ts'],
  outdir,
  platform: 'node',
  bundle: true,
  external: ['electron'],
  target: 'node22',
  outExtension: { '.js': '.cjs' }
})
writeFileSync(
  resolve(outdir, 'package.json'),
  JSON.stringify({ main: 'main.cjs', name: 'director', version: '1.0.0', productName: 'Director' })
)
copyFileSync('LICENSE', resolve(outdir, 'LICENSE'))
await build({
  root: resolve('src/director'),
  base: './',
  configFile: false,
  envFile: false,
  plugins: [
    react(),
    tailwind(),
    {
      name: 'director-package-audit',
      generateBundle() {
        const files = [...Object.keys(graph.metafile.inputs), ...this.getModuleIds()]
          .filter((p) => !p.includes('node_modules'))
          .map((p) => p.replace(`${process.cwd()}/`, ''))
          .sort()
        if (
          files.some((p) =>
            /src\/(cli|main\/(startup|agent-hooks|claude-accounts|rate-limits|updater|cli|orca-profiles))\//.test(
              p
            )
          )
        ) {
          throw new Error('Unexpected desktop module in Director')
        }
        writeFileSync(resolve(process.argv[2], 'modules.txt'), files.join('\n'))
      }
    }
  ],
  resolve: { alias: { '@': resolve('src/renderer/src') } },
  build: { outDir: resolve(outdir, 'ui'), target: 'es2022', reportCompressedSize: false }
})
