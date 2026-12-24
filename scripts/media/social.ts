/**
 * The social card, over the backdrop (docs/assets/media/backdrop.jpg); on plain black, the picture of how a run works
 * and framed shots of the web view.
 *
 *   bun scripts/media/social.ts card docs/assets/social.png                 the social card, 1200 × 630
 *   bun scripts/media/social.ts run docs/assets/media/run.png               how a run works, 1280 × 500 at 2×
 *   bun scripts/media/social.ts <web-desktop.png|web-phone.png> <out.png>   a shot of the web view, on black
 */
import { readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { openPage } from "./shoot.ts"

const [what, out] = process.argv.slice(2)
if (!what || !out) {
  console.error("usage: bun scripts/media/social.ts <card|run|shot.png> <out.png>")
  process.exit(2)
}
const assets = join(import.meta.dir, "..", "..", "docs", "assets")
const url = (...p: string[]) => pathToFileURL(resolve(assets, ...p)).href
const BACKDROP = `url(${url("media", "backdrop.jpg")}) center / cover`

function card(): [string, number, number] {
  const agents = ["claude-color", "openai", "gemini-color", "opencode", "cursor", "githubcopilot", "mistral-color", "goose", "kimi-color", "amp"]
  const svg = (f: string) => readFileSync(join(assets, "agents", `${f}.svg`), "utf8").replaceAll('"1em"', '"62"')
  const mark = readFileSync(join(assets, "logo.svg"), "utf8").replace('width="96" height="96"', 'width="92" height="92"')
  const html = `<style>
@font-face { font-family: Plex; src: url(${url("fonts", "plex-sans.woff2")}); font-weight: 100 700; }
body { width: 1200px; height: 630px; color: #f4f1ea; font-family: Plex; background: linear-gradient(rgba(6,8,14,.5), rgba(6,8,14,.5)), ${BACKDROP}; position: relative; }
.brand { position: absolute; left: 76px; top: 68px; display: flex; align-items: center; gap: 24px; font: 600 60px/1 Plex; letter-spacing: -.02em; }
.brand svg { border-radius: 19px; box-shadow: 0 10px 30px rgba(0,0,0,.4); }
h1 { position: absolute; left: 76px; top: 208px; margin: 0; font: 600 82px/1.06 Plex; letter-spacing: -.028em; }
.agents { position: absolute; left: 80px; right: 80px; bottom: 72px; display: flex; align-items: center; justify-content: space-between; }
.agents svg { width: 66px; height: 66px; filter: drop-shadow(0 6px 14px rgba(0,0,0,.45)); }
</style><div class="brand">${mark}Baton</div><h1>Run your coding agents<br>as one team</h1>
<div class="agents">${agents.map(svg).join("")}</div>`
  return [html, 1200, 630]
}
function run(): [string, number, number] {
  const svg = (f: string, size: number) => readFileSync(join(assets, "agents", `${f}.svg`), "utf8").replaceAll('"1em"', `"${size}"`)
  const mark = readFileSync(join(assets, "logo.svg"), "utf8").replace('width="96" height="96"', 'width="104" height="104"')
  const Y = 232
  const rows = [Y - 128, Y, Y + 128]
  const agents = [
    ["claude-color", "Claude Code", "Fix the redirect", "#e08a6a"],
    ["openai", "Codex", "Write the test", "#f4f4f2"],
    ["gemini-color", "Gemini", "Check every caller", "#6ea8ff"],
  ] as const
  const gates = [
    [862, "Task check", "its tests pass"],
    [977, "Review", "by another AI"],
    [1092, "Your checks", "tests, lint"],
  ] as const
  const lines = agents
    .map(([, , , color], i) => {
      const y = rows[i]
      return `<path d="M392 ${Y}C440 ${Y} 432 ${y} 480 ${y}" stroke="#5b5d63"/><path d="M752 ${y}C808 ${y} 780 ${Y} 836 ${Y}" stroke="${color}"/>`
    })
    .join("")
  const html = `<style>
@font-face { font-family: Plex; src: url(${url("fonts", "plex-sans.woff2")}); font-weight: 100 700; }
body { width: 1280px; height: 500px; background: #000; color: #f7f7f5; font: 400 18px/1.3 Plex; position: relative; }
body > * { position: absolute; }
.glass { box-sizing: border-box; border-radius: 20px; background: linear-gradient(#1b1c1f, #111214); box-shadow: inset 0 0 0 1px rgba(255,255,255,.13), inset 0 1px 0 rgba(255,255,255,.12); }
b { display: block; font-weight: 600; font-size: 21px; } span { color: #a9abb1; }
.mid { text-align: center; transform: translateX(-50%); white-space: nowrap; }
.task { left: 36px; top: ${Y - 62}px; width: 204px; height: 124px; padding: 20px 22px; font-size: 21px; }
.task span { display: block; font-size: 17px; margin-bottom: 5px; }
.mark { left: 288px; top: ${Y - 52}px; } .mark svg { display: block; border-radius: 23px; }
.agent { left: 480px; width: 272px; height: 104px; display: flex; align-items: center; gap: 20px; padding: 0 24px; }
.agent svg { flex: none; }
</style>
<svg width="1280" height="500" fill="none" stroke-width="3" stroke-linecap="round"><path d="M240 ${Y}H288" stroke="#5b5d63"/>${lines}<path d="M836 ${Y}H1176" stroke="#7ee2a0"/>
${gates.map(([x]) => `<circle cx="${x}" cy="${Y}" r="21" fill="#7ee2a0" stroke="#000" stroke-width="8"/><path d="M${x - 8} ${Y + 1}l6 6 11-12" stroke="#0b0d10" stroke-width="3.6" stroke-linejoin="round"/>`).join("")}
<g transform="translate(1186 ${Y - 26}) scale(2.17)" stroke="#f7f7f5" stroke-width="2"><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M6 3v12M18 9a9 9 0 0 1-9 9"/></g></svg>
<div class="glass task"><span>You ask</span>Fix the login redirect</div>
<div class="mark">${mark}</div><div class="mid" style="left:340px;top:${Y + 50}px"><b>Lead</b><span>plans, splits</span></div>
${agents.map(([logo, name, job], i) => `<div class="glass agent" style="top:${rows[i]! - 52}px">${svg(logo, 50)}<div><b>${name}</b><span>${job}</span></div></div>`).join("")}
<div class="mid" style="left:616px;top:436px"><span>Each works in its own copy of the project</span></div>
${gates.map(([x, name, what]) => `<div class="mid" style="left:${x}px;top:${Y + 40}px"><b style="font-size:19px">${name}</b><span style="font-size:16px">${what}</span></div>`).join("")}
<div class="mid" style="left:1212px;top:${Y + 40}px"><b style="font-size:19px">Merged</b><span style="font-size:16px">your branch</span></div>`
  return [html, 1280, 500]
}
function shot(): [string, number, number] {
  const phone = basename(what as string).includes("phone")
  const [w, h, pad, r] = phone ? [412, 915, 48, 30] : [1440, 900, 72, 14]
  const html = `<style>body { width: ${w + pad * 2}px; height: ${h + pad * 2}px; background: #000; }
img { position: absolute; left: ${pad}px; top: ${pad}px; width: ${w}px; height: ${h}px; border-radius: ${r}px; box-shadow: 0 0 0 1px rgba(255,255,255,.16); }</style>
<img src="${pathToFileURL(resolve(what as string)).href}">`
  return [html, w + pad * 2, h + pad * 2]
}

const [html, w, h] = what === "card" ? card() : what === "run" ? run() : shot()
const page = join(tmpdir(), `baton-picture-${process.pid}.html`)
writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>body { margin: 0; overflow: hidden; }</style>${html}`)
const p = await openPage(pathToFileURL(page).href, w, h, what === "card" ? 1 : 2)
await p.evaluate("Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]).then(() => 1)")
writeFileSync(out, await p.shot())
await p.close()
