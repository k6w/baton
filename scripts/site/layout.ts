/** Shared pieces of the website: config, escaping, icons, <head>, top bar, footer. */
import { readFileSync } from "node:fs"
import { BATON_VERSION } from "../../packages/protocol/src/version.ts"

export const VERSION = BATON_VERSION
export const REPO = process.argv.includes("--repo") ? process.argv[process.argv.indexOf("--repo") + 1] : (process.env.BATON_REPO ?? "k6w/baton")
export const GH = `https://github.com/${REPO}`
const [OWNER = "k6w", NAME = "baton"] = REPO.split("/")
// baton.drwn.net passes GitHub Pages on (scripts/site/cloudflare); a fork's site is on its own Pages address
export const SITE = REPO === "k6w/baton" ? "https://baton.drwn.net" : `https://${OWNER}.github.io/${NAME}`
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

/** The mark: the carrot on its black tile. Same drawing as docs/assets/logo.svg. */
export const MARK = `<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6.4"/><path d="M20.51 4.17C20.02 4.23 19.19 4.65 18.39 5.24C17.27 6.06 16.97 6.77 17.3 7.87C17.34 8.01 17.44 8.29 17.64 8.83C17.72 9.05 17.82 9.3 17.85 9.39C17.88 9.48 17.99 9.79 18.1 10.07C18.5 11.17 18.51 11.28 18.24 11.1C18.09 11 18.05 11 18.05 11.07C18.05 11.12 18.09 11.24 18.12 11.31C18.15 11.37 18.46 11.67 18.56 11.74C18.68 11.82 18.81 11.91 18.94 12.03C19.01 12.09 19.12 12.18 19.19 12.24C19.38 12.39 19.54 12.53 19.68 12.68C20.21 13.23 20.2 13.22 20.36 13.25C20.58 13.29 20.59 13.26 20.43 13.04C20.26 12.82 20.47 12.83 21.41 13.1C21.9 13.24 22.2 13.35 22.91 13.67C23.06 13.73 23.46 13.94 23.65 14.05C24.22 14.37 24.42 14.43 24.69 14.36C25.33 14.2 25.51 13.19 25.11 11.98C24.78 10.95 24.05 10.56 22.87 10.77C22.5 10.84 22.3 10.89 21.83 11.05C21.48 11.16 21.45 11.17 21.42 11.12C21.38 11.07 21.42 11.02 21.61 10.9C22.07 10.59 22.61 10.36 23.22 10.22C23.61 10.12 23.57 10.13 24.09 10.05C24.15 10.05 24.25 10.04 24.32 10.03C24.39 10.02 24.47 10.01 24.51 10.01C24.54 10 24.66 10 24.76 9.99C24.86 9.98 24.99 9.98 25.04 9.97C25.1 9.96 25.27 9.96 25.42 9.95C25.56 9.94 25.69 9.94 25.69 9.93C25.7 9.93 25.83 9.92 25.99 9.92C26.15 9.91 26.29 9.9 26.3 9.9C26.31 9.89 26.39 9.88 26.47 9.88C27.63 9.76 28.07 9.12 27.49 8.38C27 7.74 26.23 7.05 25.73 6.81C25.16 6.53 24.72 6.55 23.87 6.89C22.64 7.38 21.61 8.26 20.59 9.69C20.36 10.01 20.33 10.04 20.28 9.99C20.23 9.95 20.28 9.76 20.48 9.22C20.51 9.13 20.58 8.94 20.63 8.8C20.68 8.66 20.75 8.47 20.78 8.39C20.84 8.22 21 7.82 21.11 7.56C21.78 5.97 21.96 5.43 21.92 5.1C21.85 4.47 21.24 4.07 20.51 4.17" fill="#4fb61e"/><path d="M15.48 10.2C13.89 10.36 12.81 11.23 11.33 13.55C11.13 13.86 10.86 14.3 10.76 14.48C10.73 14.54 10.64 14.72 10.54 14.88C9.9 16.04 9.35 17.22 8.78 18.59C8.73 18.71 8.67 18.86 8.65 18.93C8.55 19.15 8.38 19.62 8.18 20.15C7.82 21.15 7.47 22.31 7.27 23.21C6.99 24.49 7.05 25.25 7.47 25.69C7.89 26.14 8.48 26.09 9.79 25.5C10.39 25.22 11.08 24.85 11.84 24.39C11.98 24.3 12.16 24.19 12.24 24.14C12.5 23.99 12.9 23.72 13.3 23.45C13.52 23.31 13.77 23.14 13.86 23.08C14.39 22.73 15.56 21.9 16.34 21.33C17.05 20.81 17.22 20.68 17.44 20.51C17.55 20.42 17.73 20.29 17.83 20.22C19.05 19.28 19.99 18.45 20.43 17.9C21.68 16.34 21.62 14.53 20.29 12.96C20.26 12.91 20.21 12.85 20.19 12.82C20.12 12.69 19.88 12.44 19.61 12.2C19.55 12.15 19.45 12.07 19.4 12.02C19.35 11.97 19.25 11.89 19.18 11.83C19.11 11.78 19 11.69 18.94 11.63C18.73 11.46 18.62 11.38 18.54 11.35C18.51 11.34 18.45 11.31 18.42 11.29C17.44 10.6 16.89 10.35 16.09 10.22C15.94 10.2 15.6 10.18 15.48 10.2" fill="#ff7400"/><path d="M14.06 12.9C13.1 13.01 13.13 13.98 14.1 14.18C14.56 14.27 14.68 14.31 15.02 14.42C16.03 14.76 16.87 15.26 17.78 16.07C18.34 16.57 18.97 16.02 18.53 15.41C18.17 14.9 17.43 14.24 16.77 13.82C15.83 13.24 14.65 12.84 14.06 12.9M11.34 16.28C10.59 16.39 10.39 17.15 11.02 17.45C11.13 17.5 11.22 17.52 11.43 17.55C11.5 17.56 11.57 17.57 11.58 17.57C11.59 17.57 11.66 17.58 11.73 17.59C12.75 17.74 13.74 18.18 14.81 18.94C15.18 19.2 15.49 19.18 15.64 18.87C15.79 18.56 15.62 18.27 14.97 17.71C13.99 16.87 12.19 16.16 11.34 16.28M9.92 19.88C9.63 19.93 9.47 20.05 9.4 20.26C9.28 20.61 9.53 20.89 10.01 20.94C10.79 21 11.75 21.33 12.45 21.77C12.94 22.08 13.36 21.93 13.3 21.46C13.25 21.1 12.43 20.49 11.6 20.19C11.5 20.16 11.4 20.12 11.38 20.11C10.94 19.95 10.19 19.82 9.92 19.88" fill="#fff"/></svg>`

const SEARCH_ICON = `<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`

export function head(title: string, description: string, path: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#000000">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}">
<link rel="canonical" href="${SITE}/${path}">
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
