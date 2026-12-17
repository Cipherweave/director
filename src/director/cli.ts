import { connect } from 'node:net'
import { resolve } from 'node:path'

const socket = connect(resolve(__dirname, '../../../data/director.sock'))
socket.setEncoding('utf8')
socket.setTimeout(15000, () => socket.destroy(new Error('Timeout')))
let output = ''
socket.on('connect', () =>
  socket.write(
    `${JSON.stringify({ args: process.argv.slice(2), caller: process.env.DIRECTOR_CALLER ?? (process.stdin.isTTY ? undefined : 'noninteractive') })}\n`
  )
)
socket.on('data', (chunk) => {
  output += chunk
})
socket.on('error', () => {
  console.error('Director is not running or unavailable. Start this copy of Director.')
  process.exitCode = 1
})
socket.on('end', () => {
  try {
    const response = JSON.parse(output)
    if (!response.ok) {
      throw new Error(response.error)
    }
    console.log(JSON.stringify(response.result))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid Director response')
    process.exitCode = 1
  }
})
