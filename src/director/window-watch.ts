import type { WebContents } from 'electron'

/**
 * The window can freeze while the main process is fine (its own JavaScript, painting, the GPU).
 * Electron says when it stops answering and when it answers again: both go into signals.log, the
 * first with the JavaScript the window was running, so a frozen window is readable from the log.
 */
export function watchWindow(contents: WebContents, write: (line: string) => void) {
  let since = 0
  contents.on('unresponsive', () => {
    since = Date.now()
    write('stall: window not responding')
    void Promise.resolve(contents.mainFrame?.collectJavaScriptCallStack?.())
      .then((stack) => {
        if (stack) {
          write(`stall: window was running ${stack.trim().split('\n').slice(0, 6).join(' < ')}`)
        }
      })
      .catch(() => {})
  })
  contents.on('responsive', () => {
    if (since) {
      write(`stall: window responding again after ${Date.now() - since} ms`)
      since = 0
    }
  })
}
