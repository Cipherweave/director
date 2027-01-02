// Director's own unit tests, from source: no package has to be built first.
import { appendFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { configDefaults } from 'vitest/config'
import { goEnv } from './go.mjs'
import { runFolder } from './test-folder.mjs'

const root = resolve(import.meta.dirname, '../..')
// All the tests make is in here, and goes at the end of the run, whatever came of it.
const made = runFolder()
const journal = process.env.VITEST_UNIT_JOURNAL
function record(event, module) {
  appendFileSync(journal, JSON.stringify([event, module.relativeModuleId]) + '\n')
}
// Some of them compile the Go helper.
Object.assign(process.env, goEnv())
export default {
  root,
  resolve: { alias: { '@': resolve(root, 'src/renderer/src') } },
  ssr: { resolve: { conditions: ['director-source', 'node', 'import', 'module', 'default'] } },
  test: {
    environment: 'node',
    ...(journal && {
      reporters: [
        ...configDefaults.reporters,
        {
          // Vitest queues the file from its worker before importing it.
          onTestModuleQueued: (module) => record('start', module),
          onTestModuleEnd: (module) => record('end', module)
        }
      ]
    }),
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
    // The module cache starts empty: the first test to load the app takes longer beside others.
    hookTimeout: 30000,
    // Else in node_modules, one more set for each work copy, and nothing ever empties it.
    fsModuleCachePath: resolve(made, 'modules'),
    env: { DIRECTOR_MAP_ROOT: made, DIRECTOR_BACKGROUND_LAUNCH: '1' }
  }
}
