// Director's own unit tests, from source: no package has to be built first.
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
export default {
  root,
  resolve: { alias: { '@': resolve(root, 'src/renderer/src') } },
  ssr: { resolve: { conditions: ['orca-source', 'node', 'import', 'module', 'default'] } },
  test: {
    environment: 'node',
    include: [
      'src/director/**/*.test.ts',
      'src/shared/agent-map/*.test.ts',
      'src/main/memory/map-*.test.ts',
      'src/main/memory/old-list.test.ts'
    ],
    pool: 'forks',
    maxWorkers: process.env.CI ? 2 : 3,
    // Some tests hold a time limit that a slow, shared build computer misses now and then.
    retry: process.env.CI ? 2 : 0,
    testTimeout: 15000,
    env: { ORCA_MAP_ROOT: '/tmp', ORCA_BACKGROUND_LAUNCH: '1' }
  }
}
