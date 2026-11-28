/** Shared pieces of the website: config, escaping, icons, <head>, top bar, footer. */
import { readFileSync } from "node:fs"
import { BATON_VERSION } from "../../packages/protocol/src/version.ts"

export const VERSION = BATON_VERSION
export const REPO = process.argv.includes("--repo") ? process.argv[process.argv.indexOf("--repo") + 1] : (process.env.BATON_REPO ?? "k6w/baton")
export const GH = `https://github.com/${REPO}`
const [OWNER = "k6w", NAME = "baton"] = REPO.split("/")
export const SITE = `https://${OWNER}.github.io/${NAME}`
// the site serves install.sh too: a shorter line to copy
export const INSTALL = `curl -fsSL ${SITE}/install.sh | sh`
export const INSTALL_WIN = `irm ${SITE}/install.ps1 | iex`

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

/** A Lucide icon (docs/assets/icons, ISC), inlined so it follows the text color. */
export function icon(name: string, cls = "i"): string {
  const svg = readFileSync(`docs/assets/icons/${name}.svg`, "utf8").replace(/<!--[\s\S]*?-->/g, "")
  return svg
    .replace(/<svg[\s\S]*?>/, (open) => open.replace(/class="[^"]*"/, `class="${cls}" aria-hidden="true"`).replace(/\s(width|height)="[^"]*"/g, ""))
    .replace(/\n\s*/g, " ")
    .trim()
}

/** An agent logo (docs/assets/agents, LobeHub, MIT). */
export function agentLogo(file: string): string {
  return readFileSync(`docs/assets/agents/${file}.svg`, "utf8")
    .replace(/<title>[\s\S]*?<\/title>/, "")
    .replace(/\s(width|height|style)="[^"]*"/g, "")
    .replace("<svg", '<svg class="alogo" aria-hidden="true"')
}

/** The mark: a terminal prompt whose baton is being passed. Same drawing as docs/assets/logo.svg. */
export const MARK = `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#1a1813"/><path d="M8.5 10 14.5 16 8.5 22" fill="none" stroke="#f4f1ea" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M18 23.5 25 8.5" stroke="#ff6a2b" stroke-width="2.6" stroke-linecap="round"/><circle cx="17.6" cy="23.4" r="2.9" fill="#ff6a2b"/></svg>`

const SEARCH_ICON = `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`

export function head(title: string, description: string, path: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#f4f1ea" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#13120f" media="(prefers-color-scheme: dark)">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${SITE}/${path}">
<meta property="og:image" content="${SITE}/assets/social.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:image" content="${SITE}/assets/social.png">
<link rel="icon" href="assets/logo.svg" type="image/svg+xml">
<link rel="preload" href="assets/fonts/plex-sans.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="assets/fonts/jetbrains-mono.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="assets/site/site.css?v=${VERSION}">
<script src="assets/site/site.js?v=${VERSION}" defer></script></head>`
}

export const topbar = (here: "home" | "docs" | "changelog") => `<a class="skip" href="#content">Skip to content</a>
<header class="top"><div class="top-in">
<a class="brand" href="index.html" aria-label="Baton home">${MARK}<span>baton</span></a>
<nav aria-label="Site"><a href="quickstart.html"${here === "docs" ? ' aria-current="page"' : ""}>Docs</a><a href="changelog.html"${here === "changelog" ? ' aria-current="page"' : ""}>Changelog</a><a href="${GH}">GitHub</a></nav>
<button class="search-btn" type="button" data-search aria-label="Search the docs">${SEARCH_ICON}<span>Search</span><kbd>/</kbd></button>
</div></header>`

/** The search dialog (filled by site.js from assets/search.json). */
export const searchDialog = `<dialog class="search" aria-label="Search the docs"><form method="dialog" class="search-in" role="search">
${SEARCH_ICON}<input type="search" name="q" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off" spellcheck="false"><button type="submit" class="search-close" aria-label="Close search">esc</button></form>
<ol class="search-res" aria-live="polite"></ol></dialog>`

export const footer = `<footer class="site"><div class="foot-in">
<div class="foot-brand">${MARK}<p>Baton ${VERSION}<br>MIT licensed. No tracking on this site.</p></div>
<nav aria-label="Docs"><b>Docs</b><a href="quickstart.html">Quickstart</a><a href="concepts.html">How Baton works</a><a href="cli.html">Command line</a><a href="troubleshooting.html">Troubleshooting</a></nav>
<nav aria-label="Project"><b>Project</b><a href="${GH}">Source on GitHub</a><a href="${GH}/releases">Releases</a><a href="changelog.html">Changelog</a><a href="${GH}/issues">Report an issue</a></nav>
</div></footer>`

/** The install command with a macOS/Linux | Windows switch (works without JS). `id` keeps two of them apart. */
export const installBox = (id: string) => `<div class="inst">
<div class="inst-tabs" role="radiogroup" aria-label="Operating system"><input type="radio" name="os-${id}" id="unix-${id}" checked><label for="unix-${id}">macOS, Linux</label><input type="radio" name="os-${id}" id="win-${id}"><label for="win-${id}">Windows</label></div>
<div class="install unix"><span class="ps1" aria-hidden="true">$</span><code>${esc(INSTALL)}</code><button class="copy" type="button" data-copy="${esc(INSTALL)}" aria-label="Copy the install command">${icon("copy")}</button></div>
<div class="install win"><span class="ps1" aria-hidden="true">PS&gt;</span><code>${esc(INSTALL_WIN)}</code><button class="copy" type="button" data-copy="${esc(INSTALL_WIN)}" aria-label="Copy the install command">${icon("copy")}</button></div>
</div>`
