import { build as bundle } from 'esbuild'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { resolve } from 'node:path'
import { writeFileSync, copyFileSync, readFileSync } from 'node:fs'
const outdir = resolve(process.argv[2], 'runtime/resources/app')
const graph = await bundle({
  metafile: true,
  conditions: ['orca-source'],
  define: {
    'process.env.DIRECTOR_PACKAGED': JSON.stringify(process.argv[3] === '--portable' ? '1' : '0')
  },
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
  JSON.stringify({
    main: 'main.cjs',
    name: 'director',
    version: process.argv[4] ?? '1.0.0',
    description: 'Coordinate Claude Code and Codex in one workspace',
    author: 'Director contributors',
    productName: 'Director'
  })
)
copyFileSync('config/agent-map/icons/256x256.png', resolve(outdir, 'director.png'))
copyFileSync('LICENSE', resolve(outdir, 'LICENSE'))
await build({
  root: resolve('src/director'),
  base: './',
  configFile: false,
  envDir: false,
  plugins: [
    react(),
    tailwind(),
    {
      name: 'director-package-audit',
      resolveId(id) {
        if (id === 'director-drawing.css') {
          return '\0director-drawing.css'
        }
      },
      load(id) {
        if (id !== '\0director-drawing.css') {
          return
        }
        const page = readFileSync('design/agent-map/wide.html', 'utf8')
        const start = page.indexOf('@font-face')
        const end = page.indexOf('/* 2F', start)
        if (start === -1 || end === -1) {
          throw new Error('Drawing stylesheet missing')
        }
        return page.slice(start, end)
      },
      generateBundle() {
        const files = [...Object.keys(graph.metafile.inputs), ...this.getModuleIds()]
          .filter((p) => !p.includes('node_modules'))
          .map((p) =>
            p.replaceAll('\\', '/').replace(`${process.cwd().replaceAll('\\', '/')}/`, '')
          )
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
  build: {
    cssMinify: false,
    outDir: resolve(outdir, 'ui'),
    target: 'es2022',
    reportCompressedSize: false
  }
})
