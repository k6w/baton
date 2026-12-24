/**
 * The remote web app: one page for phones and desktops alike, with its script, styles, icons and the agents'
 * logos inside it. Only the fonts come from the daemon (/assets/…); without them it uses the system's. Talks to /api/* with the token from the URL fragment.
 * The parts live in ./web: the look (styles.ts), icons and logos, and the behaviour (client.ts and what it
 * imports, embedded with toString() like the Markdown renderer).
 */

import { formatReviewBlock, placeSpeech, reviewAddressed, reviewDiffLines, reviewHash, reviewLocation, reviewSelect } from "@batonsh/protocol"
import { mdToHtml } from "./md-html.ts"
import { clientSource } from "./web/client.ts"
import { fuzzyMatch, highlight, isLongPaste, pasteLabel, spending, tabFor, withPastes } from "./web/compose.ts"
import { ICON_SPRITE, MARK_SVG } from "./web/icons.ts"
import { LOGO_OF, LOGO_SPRITE } from "./web/logos.ts"
import { readOnlyBadge, readOnlyCss, shareTokenFromHash, watchersText } from "./web/readonly.ts"
import { STYLES } from "./web/styles.ts"

/** The logo: the mark on its black tile (docs/assets/logo.svg). */
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6.4"/>${MARK_SVG.replace("<svg ", '<svg x="6.3" y="3.87" width="22.47" height="22.47" ')}</svg>`
const TILE = `<span class="tile">${LOGO}</span>`

/** The self-contained helpers the script gets as `W.lib`, each embedded by name. */
const HELPERS: Record<string, unknown> = {
  mdToHtml,
  fuzzyMatch,
  highlight,
  isLongPaste,
  pasteLabel,
  withPastes,
  placeSpeech,
  spending,
  tabFor,
  reviewDiffLines,
  formatReviewBlock,
  reviewAddressed,
  reviewLocation,
  reviewSelect,
  reviewHash,
  shareTokenFromHash,
  readOnlyBadge,
  watchersText,
}
const LIB = `{ LOGO_OF: ${JSON.stringify(LOGO_OF)}, ${Object.entries(HELPERS)
  .map(([name, f]) => `${name}: ${String(f)}`)
  .join(", ")} }`
const icon = (name: string, cls = "") => `<svg class="i${cls && ` ${cls}`}" aria-hidden="true"><use href="#i-${name}"/></svg>`

/** The page's script as embedded. */
export const REMOTE_SCRIPT = clientSource(LIB)

export const REMOTE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#000000">
<meta name="color-scheme" content="dark">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>Baton</title>
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/assets/app/apple-touch-icon.png">
<link rel="icon" id="fav" href="data:image/svg+xml,${encodeURIComponent(LOGO)}">
<style>${readOnlyCss()}
${STYLES}</style>
</head>
<body>
${ICON_SPRITE}
${LOGO_SPRITE}
<div class="app" id="app">
  <aside class="side pane" id="side" aria-label="Team">
    <div class="brand">${TILE}<div id="proj"><b>Baton</b></div></div>
    <div id="teamActs"></div>
    <nav class="tree" id="agentsNav" aria-label="Agents"><div class="skel pad" aria-hidden="true"><i></i><i></i><i></i></div></nav>
    <div class="foot" id="foot"></div>
  </aside>
  <main class="main">
    <div class="stage pane">
      <header class="top" id="runhead"><div class="bar" id="bar"></div><nav class="nav" id="nav" aria-label="Views"></nav><button class="ib more-b" id="more" type="button" data-menu aria-haspopup="dialog" aria-expanded="false" aria-label="Actions and details" title="Actions and details">${icon("run")}</button></header>
      <div id="roBadge"></div>
      <span class="conn off" data-conn role="status"><span class="spin"></span>Connecting…</span>
      <div id="banner" role="status"></div>
      <div class="scroll" id="scroll"><div class="content" id="content"><div class="skel" aria-busy="true"><i></i><i></i><i></i></div></div></div>
      <button class="btn sm jump" id="jump" type="button" hidden>${icon("down")}Latest</button>
    </div>
    <section class="ask" id="ask" aria-label="Waiting for you" hidden></section>
    <form class="composer" id="composer" autocomplete="off">
      <div class="suggest" id="suggest" role="listbox" aria-label="Suggestions" hidden></div>
      <div class="pastes" id="pastes" hidden></div>
      <div class="dict" id="dict" hidden></div>
      <textarea id="text" rows="2" placeholder="Give the team a task" aria-label="Message" aria-autocomplete="list" aria-controls="suggest" enterkeyhint="send" autocapitalize="sentences"></textarea>
      <div class="cbar">
        <button class="ib" type="button" data-attach aria-haspopup="dialog" aria-label="Attach a file" title="Attach a file">${icon("clip")}</button>
        <button class="ib slash" type="button" data-commands aria-haspopup="dialog" aria-label="Commands" title="Commands (Ctrl K)">/</button>
        <button class="ib mic" id="mic" type="button" aria-pressed="false" aria-label="Dictate" title="Dictate (Alt V)">${icon("mic")}</button>
        <button class="chip to" id="to" type="button" data-to aria-haspopup="dialog"></button>
        <button class="chip model" id="model" type="button" data-model="" aria-haspopup="dialog"></button>
        <span class="grow"></span>
        <div class="sendbox" id="sendbox"><button class="send" id="send" type="submit" disabled>Send</button><button class="send" id="dlv" type="button" data-dlv aria-haspopup="dialog" aria-label="How to send it while the agent works" title="How to send it" hidden>${icon("chev", "chev")}</button></div>
      </div>
    </form>
  </main>
  <div id="scrim"></div>
  <aside class="insp pane" id="insp" aria-label="Actions and details">
    <div class="grab" aria-hidden="true"></div>
    <div class="sheet-h"><button class="ib close" type="button" data-menu aria-label="Close">${icon("x")}</button></div>
    <div class="insp-b" id="inspB"><div class="skel" aria-hidden="true"><i></i><i></i><i></i></div></div>
  </aside>
</div>
<nav class="tabbar" id="tabbar" aria-label="Views"></nav>
<div class="toasts" id="toasts" role="status" aria-live="polite"></div>
<div class="sr" id="announce" role="status" aria-live="polite"></div>
<div id="layer"></div>
<script>(() => {
${REMOTE_SCRIPT}
})()</script>
</body>
</html>`
