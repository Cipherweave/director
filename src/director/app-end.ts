// Ties the record of how the app ended (last-run.ts) to what Electron and the window report.
import { app, crashReporter, powerMonitor, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import { root } from './runtime'
import { lastRun, stateOf } from './last-run'
import type { View } from './shared'

const crashes = join(root, 'director', 'crashes')

/** A crash leaves a file on this computer, and only there. Before the app is ready. */
export function keepCrashes() {
  app.setPath('crashDumps', crashes)
  crashReporter.start({ uploadToServer: false })
}

export function watchEnd(saved: View & { others?: View[] }) {
  const life = lastRun(root, crashes)
  if (life.ending?.text) {
    for (const view of [saved, ...(saved.others ?? [])]) {
      view.setupNotice = life.ending.text
    }
  }
  process.on('uncaughtExceptionMonitor', (err) => life.trouble(`${err.name}: ${err.message}`))
  process.once('exit', () => life.closing('itself'))
  app.on('before-quit', () => life.closing('itself'))
  app.on('child-process-gone', (_e, d) => {
    if (d.reason !== 'clean-exit') {
      life.trouble(`${d.type} process: ${d.reason}, code ${d.exitCode}`)
    }
  })
  return {
    closing: life.closing,
    follow(win: BrowserWindow, views: () => View[]) {
      life.follow(() => stateOf(views()))
      // Windows signs out or shuts down; elsewhere the computer says so itself.
      win.on('session-end', () => life.closing('system'))
      if (process.platform !== 'win32') {
        powerMonitor.on('shutdown', () => life.closing('system'))
      }
      win.on('close', () => life.closing('window'))
      win.webContents.on('render-process-gone', (_e, d) => {
        if (d.reason !== 'clean-exit') {
          life.trouble(`window process: ${d.reason}, code ${d.exitCode}`)
        }
      })
    }
  }
}
