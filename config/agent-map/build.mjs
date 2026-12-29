import { buildIdentity } from './build-identity.mjs'
import { build as bundle } from 'esbuild'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { resolve } from 'node:path'
import { writeFileSync, copyFileSync, readFileSync } from 'node:fs'
import { requireRoom } from './build-room.mjs'
import { version } from './version.mjs'

requireRoom()
const dev = process.argv.includes('--dev')
const product = dev ? 'Director Dev' : 'Director'
const slug = dev ? 'director-dev' : 'director'
const iconsDir = dev ? 'config/agent-map/icons-dev' : 'config/agent-map/icons'
const outdir = resolve(process.argv[2], 'runtime/resources/app')
const graph = await bundle({
  metafile: true,
  conditions: ['director-source'],
  define: {
    'process.env.DIRECTOR_DEV': JSON.stringify(dev ? '1' : '0'),
    'process.env.DIRECTOR_PACKAGED': JSON.stringify(process.argv[3] === '--portable' ? '1' : '0')
  },
  entryPoints: [
    'src/director/main.ts',
    'src/director/start-aside-worker.ts',
    'src/director/preload.ts',
    'src/director/cli.ts'
  ],
  outdir,
  platform: 'node',
  bundle: true,
  external: ['electron'],
  target: 'node22',
  outExtension: { '.js': '.cjs' }
})
// The page a phone gets when this computer lets one in (remote-phone.ts).
const phone = await bundle({
  metafile: true,
  conditions: ['director-source'],
  define: { 'process.env.NODE_ENV': '"production"' },
  entryPoints: ['src/director/phone/phone.tsx', 'src/director/phone/phone.css'],
  outdir: resolve(outdir, 'phone'),
  platform: 'browser',
  jsx: 'automatic',
  bundle: true,
  minify: true,
  target: 'es2022'
})
writeFileSync(
  resolve(outdir, 'package.json'),
  JSON.stringify({
    main: 'main.cjs',
    name: slug,
    version: version,
    description: 'Coordinate Claude Code and Codex in one workspace',
    author: 'Director contributors',
    productName: product
  })
)
writeFileSync(resolve(outdir, 'build.json'), JSON.stringify(buildIdentity(version)))
copyFileSync(resolve(iconsDir, '256x256.png'), resolve(outdir, 'director.png'))
copyFileSync('LICENSE', resolve(outdir, 'LICENSE'))
// The items that go out with this version, from `checklist --release NAME`: its first start ticks them.
if (process.env.DIRECTOR_RELEASE) {
  copyFileSync(process.env.DIRECTOR_RELEASE, resolve(outdir, 'release.json'))
}
await build({
  root: resolve('src/director'),
  base: './',
  configFile: false,
  envDir: false,
  define: { 'process.env.DIRECTOR_DEV': JSON.stringify(dev ? '1' : '0') },
  plugins: [
    react(),
    tailwind(),
    {
      name: 'director-package-audit',
      transformIndexHtml(html) {
        return html.replace('<title>Director</title>', `<title>${product}</title>`)
      },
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
        const files = [
          ...Object.keys(graph.metafile.inputs),
          ...Object.keys(phone.metafile.inputs),
          ...this.getModuleIds()
        ]
          .filter((p) => !p.includes('node_modules'))
          .map((p) =>
            p.replaceAll('\\', '/').replace(`${process.cwd().replaceAll('\\', '/')}/`, '')
          )
          .sort()
        if (
          files.some((p) =>
            /src\/(cli|main\/(startup|agent-hooks|claude-accounts|rate-limits|updater|cli))\//.test(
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
