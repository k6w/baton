/** Draws media/icon.png (128×128) from the logo, docs/assets/logo.svg, in a headless browser. */
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { openPage } from "../../../scripts/media/shoot.ts"

const logo = pathToFileURL(join(import.meta.dir, "..", "..", "..", "docs", "assets", "logo.svg")).href
const p = await openPage(logo, 128, 128)
await p.evaluate("document.documentElement.setAttribute('width', 128), document.documentElement.setAttribute('height', 128), 1")
await p.clear()
writeFileSync(join(import.meta.dir, "..", "media", "icon.png"), await p.shot())
await p.close()
