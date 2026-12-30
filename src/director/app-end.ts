import { critical } from './signals'
// Ties the record of how the app ended (last-run.ts) to what Electron and the window report.
import { app, crashReporter, dialog, powerMonitor, type BrowserWindow } from 'electron'
import { appendFileSync } from 'node:fs'
import { hiddenLaunch } from './data-root'
import { join } from 'node:path'
import { root } from './runtime'
import { lastRun, stateOf } from './last-run'
import { loadsAgain } from './window-memory'
import { savedState } from './state-saver'
import type { View } from './shared'

const crashes = join(root, 'director', 'crashes')

/** A crash leaves a file on this computer, and only there. Before the app is ready. */
export function keepCrashes() {
  app.setPath('crashDumps', crashes)
  crashReporter.start({ uploadToServer: false })
}

/** The saved state. One that is there but cannot be read ends the app: it says so and writes nothing. */
export function openSaved(path: string) {
  try {
    return savedState(path, (error) => critical('state damaged', 'app-end', error))
  } catch (error) {
    critical(error instanceof SyntaxError ? 'state damaged' : 'state read', 'app-end', error, true)
    if (hiddenLaunch()) {
      const detail = String(error)
        .replace(/[\r\n]/g, ' ')
        .slice(0, 300)
      const message = `${new Date().toISOString()} saved state could not be read: ${detail}\n`
      try {
        // Electron exits immediately below, so finish writing the diagnostic first.
        appendFileSync(join(root, 'signals.log'), message)
      } catch {
        console.error(message.trimEnd())
      }
    } else {
      dialog.showErrorBox(
        'Director could not open',
        `What it saved could not be read. Nothing was changed.\n\n${path}\n${String(error).slice(0, 300)}\n\nAnother program may be using the file. Wait a moment, then open Director again.`
      )
    }
    app.exit(1)
    throw error
  }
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
      if (!life.isClosing()) critical('child exited', 'app-end')
    }
  })
  return {
    closing: life.closing,
    isClosing: life.isClosing,
    follow(
      win: BrowserWindow,
      views: () => View[],
      save: { soon: () => Promise<void>; last: () => Promise<void> }
    ) {
      life.follow(() => stateOf(views()))
      // Windows signs out or shuts down; elsewhere the computer says so itself.
      // It asks first: what changed is on disk within moments. Then comes the whole save of a clean
      // end; Windows may cut that off in the middle, and the store and its small file still stand.
      win.on('query-session-end', () => void save.soon())
      win.on('session-end', () => {
        void save.last()
        void life.closing('system')
      })
      if (process.platform !== 'win32') {
        powerMonitor.on('shutdown', () => life.closing('system'))
      }
      win.on('close', () => life.closing('window'))
      win.webContents.on('render-process-gone', (_e, d) => {
        if (d.reason !== 'clean-exit' && !loadsAgain()) {
          life.trouble(`window process: ${d.reason}, code ${d.exitCode}`)
          if (!life.isClosing() && !win.isDestroyed()) critical('window exited', 'app-end')
        }
      })
    }
  }
}
