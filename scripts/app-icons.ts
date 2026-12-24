/**
 * Draws the desktop shortcut's icons (packages/cli/assets: baton.ico, baton.icns, baton.png) and the installed web
 * app's (docs/assets/app) from the logo, docs/assets/logo.svg, in a headless browser:  bun scripts/app-icons.ts
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { openPage } from "./media/shoot.ts"

const root = resolve(import.meta.dir, "..")
const out = join(root, "packages", "cli", "assets")
mkdirSync(out, { recursive: true })

const p = await openPage(pathToFileURL(join(root, "docs", "assets", "logo.svg")).href, 512, 512)
await p.clear()
const png = new Map<number, Buffer>()
for (const n of [16, 24, 32, 48, 64, 128, 192, 256, 512]) {
  await p.evaluate(`document.documentElement.setAttribute('width', ${n}), document.documentElement.setAttribute('height', ${n}), 1`)
  png.set(n, await p.shot({ clip: { x: 0, y: 0, width: n, height: n } }))
}
/** Without the tile's round corners, for systems that cut their own shape; `zoom` keeps the carrot clear of the cut. */
const square = async (n: number, zoom: number) => {
  const pad = (32 / zoom - 32) / 2
  await p.evaluate(
    `(() => { const s = document.documentElement; s.setAttribute('viewBox', '${-pad} ${-pad} ${32 + 2 * pad} ${32 + 2 * pad}'); s.setAttribute('width', ${n}); s.setAttribute('height', ${n}); const r = s.querySelector('rect'); for (const [k, v] of [['x', ${-pad}], ['y', ${-pad}], ['width', ${32 + 2 * pad}], ['height', ${32 + 2 * pad}], ['rx', 0]]) r.setAttribute(k, v); return 1 })()`,
  )
  return p.shot({ clip: { x: 0, y: 0, width: n, height: n } })
}
const maskable = await square(512, 0.8)
const apple = await square(180, 0.94)
await p.close()
const at = (n: number) => png.get(n) as Buffer

/** ICO: a directory of PNG images (Windows Vista and later read them at every size). */
function ico(sizes: number[]): Buffer {
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((n, i) => {
    const e = 6 + 16 * i
    head.writeUInt8(n % 256, e) // 256 is written as 0
    head.writeUInt8(n % 256, e + 1)
    head.writeUInt16LE(1, e + 4)
    head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(at(n).length, e + 8)
    head.writeUInt32LE(offset, e + 12)
    offset += at(n).length
  })
  return Buffer.concat([head, ...sizes.map(at)])
}

/** ICNS: PNG chunks, each with a four-letter type that names its size. */
function icns(types: [string, number][]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const h = Buffer.alloc(8)
    h.write(type, 0, "ascii")
    h.writeUInt32BE(data.length + 8, 4)
    return Buffer.concat([h, data])
  }
  return chunk("icns", Buffer.concat(types.map(([t, n]) => chunk(t, at(n)))))
}

writeFileSync(join(out, "baton.ico"), ico([16, 24, 32, 48, 64, 256]))
writeFileSync(
  join(out, "baton.icns"),
  icns([
    ["ic11", 32],
    ["ic12", 64],
    ["ic07", 128],
    ["ic08", 256],
    ["ic09", 512],
  ]),
)
writeFileSync(join(out, "baton.png"), at(256))

const app = join(root, "docs", "assets", "app")
mkdirSync(app, { recursive: true })
writeFileSync(join(app, "icon-192.png"), at(192))
writeFileSync(join(app, "icon-512.png"), at(512))
writeFileSync(join(app, "icon-maskable-512.png"), maskable)
writeFileSync(join(app, "apple-touch-icon.png"), apple)
