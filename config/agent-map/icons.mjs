import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const suffix = process.argv.includes('--dev') ? '-dev' : ''
const out = `config/agent-map/icons${suffix}`
mkdirSync(out, { recursive: true })
const sizes = [16, 24, 32, 48, 64, 96, 128, 256, 512, 1024]
const images = []
for (const size of sizes) {
  const file = `${out}/${size}x${size}.png`
  execFileSync('gdk-pixbuf-thumbnailer', [
    '-s',
    String(size),
    `design/agent-map/director${suffix}.svg`,
    file
  ])
  const png = readFileSync(file)
  if (png.readUInt32BE(16) !== size) {
    throw new Error('Incorrect icon size')
  }
  if (size <= 256) {
    images.push(png)
  }
}
const index = Buffer.alloc(6 + images.length * 16)
index.writeUInt16LE(1, 2)
index.writeUInt16LE(images.length, 4)
let pos = index.length
images.forEach((png, i) => {
  const offset = 6 + i * 16
  index[offset] = index[offset + 1] = sizes[i] % 256
  index.writeUInt16LE(1, offset + 4)
  index.writeUInt16LE(32, offset + 6)
  index.writeUInt32LE(png.length, offset + 8)
  index.writeUInt32LE(pos, offset + 12)
  pos += png.length
})
writeFileSync(`${out}/director.ico`, Buffer.concat([index, ...images]))
