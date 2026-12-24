// RELAY_NAME=relay.example.org PORT=8080 node main.js   (RELAY_KEY and RELAY_CERT: files, if it does TLS itself)
import { readFileSync } from 'node:fs'
import { relayServer } from './node'

const { RELAY_NAME: name, PORT = '8080', RELAY_KEY: key, RELAY_CERT: cert } = process.env
if (!name || !key !== !cert) {
  console.error('Set RELAY_NAME to the address people use for this relay, and RELAY_KEY with RELAY_CERT.')
  process.exit(1)
}
const tls = key && cert ? { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') } : undefined
// Without TLS of its own only a program on this computer may reach it: the one that does TLS.
relayServer({ name, tls, behind: !tls }).server.listen(Number(PORT), tls ? undefined : '127.0.0.1')
