/**
 * Build the website: a landing page + docs/*.md + CHANGELOG → dist/site (static, light/dark,
 * readable without JavaScript; JS adds search, copy buttons and the on-page TOC highlight).
 * Published to GitHub Pages by .github/workflows/docs.yml.
 *   bun scripts/docs.ts [--repo owner/name]
 * Templates live in scripts/site/, styles and client script in docs/assets/site/.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { landing } from "./site/landing.ts"
import { esc, footer, GH, head, searchDialog, topbar, VERSION } from "./site/layout.ts"

const OUT = "dist/site"

/** [file, page, nav title, section]; order = sidebar order. */
const PAGES: [string, string, string, string][] = [
  ["docs/quickstart.md", "quickstart", "Quickstart", "Start here"],
  ["docs/concepts.md", "concepts", "How Baton works", "Start here"],
  ["docs/troubleshooting.md", "troubleshooting", "Troubleshooting & FAQ", "Start here"],
  ["docs/tui.md", "tui", "The terminal app", "Guides"],
  ["docs/dictation.md", "dictation", "Dictation", "Guides"],
  ["docs/roles.md", "roles", "Roles, skills & notes", "Guides"],
  ["docs/orchestration.md", "orchestration", "Running a team", "Guides"],
  ["docs/workspaces.md", "workspaces", "Workspaces & reviews", "Guides"],
  ["docs/agents.md", "agents", "Agents & providers", "Guides"],
  ["docs/remote.md", "remote", "Phone & web", "Guides"],
  ["docs/integrations.md", "integrations", "Teams & GitHub", "Guides"],
  ["docs/native-agent.md", "native-agent", "The Baton agent", "Guides"],
  ["docs/a2a.md", "a2a", "A2A", "Guides"],
  ["docs/screen.md", "screen", "Screen tools", "Guides"],
  ["docs/configuration.md", "configuration", "Configuration", "Reference"],
  ["docs/cli.md", "cli", "Command line", "Reference"],
  ["docs/keybindings.md", "keybindings", "Keybindings", "Reference"],
  ["docs/themes.md", "themes", "Themes & styles", "Reference"],
  ["docs/sdk.md", "sdk", "SDK & protocol", "Reference"],
  ["docs/brand.md", "brand", "The logo", "Reference"],
  ["CHANGELOG.md", "changelog", "Changelog", "Reference"],
]
const byFile = new Map<string, string>([["README.md", "index"], ...PAGES.map(([f, p]): [string, string] => [f.replace(/^docs\//, ""), p])])

const strip = (s: string) =>
  s
    .replace(/<\/(p|li|td|th|tr|h\d|pre|div|blockquote)>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
const slug = (s: string) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;/g, "")
    .toLowerCase()
    .replace(/['’]/g, "") // as GitHub does: "team's" → "teams", so one link works in both places
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")

/** Links between markdown files → pages; anything else in the repo → GitHub. */
function rewriteLinks(html: string): string {
  return html.replace(/href="([^"]+)"/g, (m, href: string) => {
    if (/^(https?:|mailto:|#)/.test(href)) return m
    const [path = "", hash] = href.split("#")
    const name = path.replace(/^(\.\/|\.\.\/)+/, "").replace(/^docs\//, "")
    const page = byFile.get(name)
    if (page) return `href="${page}.html${hash ? `#${hash}` : ""}"`
    return `href="${GH}/blob/main/${path.replace(/^(\.\/|\.\.\/)+/, "")}${hash ? `#${hash}` : ""}"`
  })
}

type Heading = { level: number; id: string; text: string }

/** ids on h2/h3 (so links and the table of contents work). The ids are the same as before the redesign: old links keep working. */
function anchor(html: string): { html: string; toc: Heading[] } {
  const toc: Heading[] = []
  const seen = new Map<string, number>()
  const out = html.replace(/<h([23])>([\s\S]*?)<\/h\1>/g, (_m, level: string, inner: string) => {
    let id = slug(inner) || "section"
    const n = seen.get(id) ?? 0
    seen.set(id, n + 1)
    if (n) id = `${id}-${n}`
    toc.push({ level: Number(level), id, text: strip(inner) })
    return `<h${level} id="${id}">${inner}<a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1"></a></h${level}>`
  })
  return { html: out, toc }
}

/** Tables scroll on their own; code blocks get a language tag and a copy button (site.js). */
function enhance(html: string): string {
  return html
    .replace(/<table>/g, '<div class="table"><table>')
    .replace(/<\/table>/g, "</table></div>")
    .replace(
      /<pre><code class="language-([\w-]+)">/g,
      (_m, lang: string) => `<pre data-lang="${esc(lang === "sh" || lang === "bash" ? "shell" : lang)}"><code class="language-${lang}">`,
    )
}

/** One search entry per section of every page. */
type Entry = { u: string; p: string; h: string; x: string }
function sections(page: string, title: string, html: string): Entry[] {
  const out: Entry[] = []
  const parts = html.split(/(?=<h[23] id=")/)
  for (const part of parts) {
    const m = /^<h[23] id="([^"]+)">([\s\S]*?)<\/h[23]>/.exec(part)
    const body = m ? part.slice(m[0].length) : part.replace(/<h1>[\s\S]*?<\/h1>/, "")
    out.push({ u: `${page}.html${m ? `#${m[1]}` : ""}`, p: title, h: m ? strip(m[2] ?? "") : title, x: strip(body).slice(0, 360) })
  }
  return out
}

rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

const index: Entry[] = []

/** The docs navigation (rendered twice: the sidebar and the phone menu). */
function sidebar(page: string): string {
  let out = ""
  let section = ""
  for (const [, p, t, s] of PAGES) {
    if (s !== section) {
      out += `${section ? "</ul>" : ""}<p class="nav-sec">${esc(s)}</p><ul>`
      section = s
    }
    out += `<li><a href="${p}.html"${p === page ? ' aria-current="page"' : ""}>${esc(t)}</a></li>`
  }
  return `${out}</ul>`
}

// ───────────────────────────── docs pages ─────────────────────────────
PAGES.forEach(([file, page, title, section], i) => {
  if (!existsSync(file)) throw new Error(`missing ${file}`)
  const md = readFileSync(file, "utf8")
  const { html: anchored, toc } = anchor(rewriteLinks(Bun.markdown.html(md, {})))
  const html = enhance(anchored)
  index.push(...sections(page, title, anchored))
  const shown = page === "changelog" ? toc.filter((t) => t.level === 2) : toc
  const tocHtml = shown.length
    ? `<nav class="toc" aria-labelledby="toc-h"><p id="toc-h">On this page</p><ol>${shown
        .map((t) => `<li class="l${t.level}"><a href="#${t.id}">${esc(t.text)}</a></li>`)
        .join("")}</ol></nav>`
    : ""
  // the first paragraph after the title reads as the page's lead
  const body = html.replace(/(<\/h1>\s*)<p>/, '$1<p class="lead">')
  const prev = PAGES[i - 1]
  const next = PAGES[i + 1]
  const pager = `<nav class="pager" aria-label="Previous and next page">${prev ? `<a class="prev" href="${prev[1]}.html"><small>Previous</small>${esc(prev[2])}</a>` : "<span></span>"}${
    next ? `<a class="next" href="${next[1]}.html"><small>Next</small>${esc(next[2])}</a>` : "<span></span>"
  }</nav>`
  const firstPara = strip(/<p>([\s\S]*?)<\/p>/.exec(html)?.[1] ?? "").slice(0, 180)
  writeFileSync(
    `${OUT}/${page}.html`,
    `${head(`${title} · Baton docs`, firstPara || "Baton runs your coding agents as one team, from one terminal.", `${page}.html`)}
<body class="docs-page">${topbar(page === "changelog" ? "changelog" : "docs")}
<details class="nav-m"><summary><span>${esc(section)}</span> / ${esc(title)}</summary><nav aria-label="Docs">${sidebar(page)}</nav></details>
<div class="docs">
<aside class="side"><nav aria-label="Docs">${sidebar(page)}</nav></aside>
<main id="content" class="doc"><article class="prose">${body}</article>${pager}
<p class="edit"><a href="${GH}/edit/main/${file}">Edit this page on GitHub</a><span>Baton ${VERSION}</span></p></main>
<div class="toc-col">${tocHtml}</div>
</div>${footer}${searchDialog}</body></html>
`,
  )
})

// ───────────────────────────── landing page ─────────────────────────────
writeFileSync(`${OUT}/index.html`, landing(searchDialog))
index.unshift({ u: "index.html", p: "Baton", h: "Baton", x: "Run Claude Code, Codex, Gemini, OpenCode and more as one team from your terminal." })
writeFileSync(`${OUT}/search.json`, JSON.stringify(index))

// assets (styles, fonts, demo GIF, screenshot, social card, logo) and the installer (`curl …/install.sh | sh` works from the site too)
cpSync("docs/assets", `${OUT}/assets`, { recursive: true })
copyFileSync("install.sh", `${OUT}/install.sh`)
copyFileSync("install.ps1", `${OUT}/install.ps1`)
writeFileSync(`${OUT}/.nojekyll`, "")
console.log(`site: landing + ${PAGES.length} pages, ${index.length} search entries → ${OUT}`)
