import { Worker } from 'node:worker_threads'

// Runs beside the main thread: a blocked thread cannot write about itself, so this thread writes
// the log file by itself (never through the main thread). It writes when a block starts, again
// while it lasts, and when it ends: a freeze that is ended from outside is still in the log.
// The main thread is paused through the inspector to read where it is; inside a native call the
// pause only lands when that call returns, so the start line says "still blocked" without a place.
const WATCH = `
const { workerData: d } = require('node:worker_threads')
const { appendFileSync } = require('node:fs')
const { Session } = require('node:inspector')
const beat = new BigInt64Array(d.beat)
const session = new Session()
session.connectToMainThread()
let since = 0, where = '', last = Date.now(), told = 0, owed = ''
const marks = [5000, 15000, 60000]
const frame = (f) => (f.functionName || '(anonymous)') + ' ' + f.url.split(/[\\\\/]/).pop() + ':' + (f.location.lineNumber + 1)
// A held file (a virus scanner) keeps the lines owed until the next try; nothing is dropped.
const write = (text) => {
  if (text) owed += new Date().toISOString() + ' ' + text + '\\n'
  try { appendFileSync(d.log, owed); owed = '' } catch {}
}
session.on('Debugger.paused', ({ params }) => {
  where ||= params.callFrames.slice(0, 6).map(frame).join(' < ')
  session.post('Debugger.resume', () => session.post('Debugger.disable'))
})
setInterval(() => {
  const now = Date.now(), seen = Number(Atomics.load(beat, 0))
  if (owed) write('')
  // This thread slept too: the whole computer paused, not the app.
  const asleep = now - last > d.limit
  last = now
  if (!since && !asleep && now - seen > d.limit) {
    since = seen
    where = ''
    told = 0
    write('stall: main process blocked for ' + Math.round(now - seen) + ' ms so far, still blocked')
    session.post('Debugger.enable', () => session.post('Debugger.pause'))
  } else if (since && now - seen >= d.limit) {
    const long = now - since
    const mark = told < marks.length ? marks[told] : marks[marks.length - 1] * (told - marks.length + 2)
    if (long >= mark) {
      told++
      write('stall: main process still blocked after ' + Math.round(long / 1000) + ' s' + (where ? ' in ' + where : ''))
    }
  } else if (since) {
    const ms = seen - since - d.every
    write('stall: main process blocked ' + Math.round(ms) + ' ms in ' + (where || 'work outside JavaScript'))
    since = 0
  }
}, 100)
`

/** Writes every block of the main thread longer than `limit` ms into `log`: start, while it lasts, end. */
export function watchStalls(log: string, { limit = 1000, every = 100 } = {}) {
  const beat = new BigInt64Array(new SharedArrayBuffer(8))
  const tick = () => Atomics.store(beat, 0, BigInt(Date.now()))
  tick()
  const timer = setInterval(tick, every)
  timer.unref()
  const worker = new Worker(WATCH, {
    eval: true,
    workerData: { beat: beat.buffer, log, limit, every }
  })
  worker.unref()
  worker.on('error', () => clearInterval(timer))
  return () => {
    clearInterval(timer)
    void worker.terminate()
  }
}
