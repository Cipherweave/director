import { build } from 'esbuild'
import { resolve } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
const read = (file) => readFileSync(file, 'utf8')
const name = 'design/agent-map/wide.html'
const page = read(name)
const result = await build({
  entryPoints: ['design/agent-map/mock.tsx'],
  bundle: true,
  minify: true,
  jsx: 'automatic',
  // The drawing runs in a plain browser page: it is never the Dev app.
  define: { 'process.env.DIRECTOR_DEV': '"0"' },
  alias: { '@': resolve('src/renderer/src') },
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' },
  write: false
})
writeFileSync(
  name,
  `${
    page.slice(0, page.indexOf('/* 2F')) +
    read('design/agent-map/stats.css') +
    read('src/director/style.css').replace(/[ \t]+$/gm, '') +
    read('src/director/caption.css') +
    read('src/director/workspace.css') +
    read('src/director/workspace-surface.css') +
    read('design/agent-map/rows.css') +
    read('design/agent-map/marks.css') +
    read('design/agent-map/branches.css') +
    page.slice(page.indexOf('</style>'), page.indexOf('<script>') + 8) +
    result.outputFiles[0].text.trimEnd().replace(/^[ \t]+$/gm, '')
  }</script><script>${read('design/agent-map/stats.js')}</script></body></html>`
)
