/**
 * The remote web app: one self-contained page (no external assets), black, for phones and
 * desktops alike. Talks to /api/* with the token from the URL fragment.
 * The parts live in ./web: the look (styles.ts), the icons (icons.ts) and the behaviour
 * (client.ts, embedded with toString() like the Markdown renderer).
 */

import { formatReviewBlock, reviewAddressed, reviewDiffLines, reviewHash, reviewLocation, reviewSelect } from "@batonsh/protocol"
import { mdToHtml } from "./md-html.ts"
import { webClient } from "./web/client.ts"
import { expandPastes, fuzzyMatch, highlight, isLongPaste, pasteLabel } from "./web/compose.ts"
import { ICON_SPRITE } from "./web/icons.ts"
import { readOnlyBadge, readOnlyCss, shareTokenFromHash, watchersText } from "./web/readonly.ts"
import { STYLES } from "./web/styles.ts"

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
<title>baton</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#ff7b3a"/><text x="16" y="22.5" font-family="system-ui,sans-serif" font-size="18" font-weight="800" text-anchor="middle" fill="#1b0b02">b</text></svg>')}">
<style>${STYLES}
${readOnlyCss()}</style>
</head>
<body>
${ICON_SPRITE}
<div class="app" id="app">
  <aside class="side" aria-label="Run">
    <div class="brand"><div class="mark" aria-hidden="true">b</div><span class="wordmark">baton</span><span class="conn" id="conn"><span class="led warn"></span><span class="sr">Connecting…</span></span>
      <button class="btn ghost icon mob-only close" type="button" data-menu aria-label="Close menu">${'<svg class="i"><use href="#i-x"/></svg>'}</button></div>
    <div class="project" id="proj"></div>
    <div class="switch" id="auto" role="radiogroup" aria-label="Autonomy"></div>
    <nav class="nav" id="nav" aria-label="Views"></nav>
    <div class="side-h"><span id="agentsH">Agents</span><button type="button" data-cmd="/spawn " title="Start agents" aria-label="Start agents">${'<svg class="i sm"><use href="#i-plus"/></svg>'}</button></div>
    <nav class="agents-nav" id="agentsNav" aria-labelledby="agentsH"></nav>
    <div class="side-foot" id="foot"></div>
  </aside>
  <main class="main">
    <header class="bar" id="bar"></header>
    <div id="banner" role="status"></div>
    <div class="scroll" id="scroll"><div class="content" id="content"></div></div>
    <button class="btn sm jump" id="jump" type="button" hidden>${'<svg class="i xs"><use href="#i-down"/></svg>'} Jump to latest</button>
    <form class="composer" id="composer" autocomplete="off">
      <div class="suggest" id="suggest" role="listbox" aria-label="Suggestions" hidden></div>
      <div class="cbox">
        <div class="pastes" id="pastes" hidden></div>
        <textarea id="text" rows="1" placeholder="Give the lead a task…" aria-label="Message" aria-describedby="to" aria-autocomplete="list" aria-controls="suggest" enterkeyhint="send" autocapitalize="sentences"></textarea>
        <div class="crow"><span class="to" id="to"></span><span class="dlv" id="dlv" role="group" aria-label="While it's working" hidden><button type="button" data-dlv="auto" class="on" aria-pressed="true" title="Steer into its turn when it can, else wait">Auto</button><button type="button" data-dlv="steer" aria-pressed="false" title="Into the turn it's running now">Steer</button><button type="button" data-dlv="queue" aria-pressed="false" title="Wait until its turn ends">Queue</button></span><span class="grow"></span><span class="hint"><kbd>Enter</kbd> send · <kbd>Shift Enter</kbd> new line · <span class="h-hist"><kbd>↑</kbd> history ·</span> <kbd>@</kbd> agent or file · <kbd>/</kbd> command</span>
          <button class="btn pri icon send" type="submit" title="Send" aria-label="Send message">${'<svg class="i"><use href="#i-send"/></svg>'}</button></div>
      </div>
    </form>
  </main>
  <aside class="insp" id="insp" aria-label="Details"></aside>
</div>
<nav class="tabbar" id="tabbar" aria-label="Views"></nav>
<div class="toasts" id="toasts" role="status" aria-live="polite"></div>
<div class="sr" id="announce" role="status" aria-live="polite"></div>
<div id="layer"></div>
<script>(${webClient.toString()})(${mdToHtml.toString()}, { fuzzyMatch: ${fuzzyMatch.toString()}, highlight: ${highlight.toString()}, isLongPaste: ${isLongPaste.toString()}, pasteLabel: ${pasteLabel.toString()}, expandPastes: ${expandPastes.toString()}, reviewDiffLines: ${reviewDiffLines.toString()}, formatReviewBlock: ${formatReviewBlock.toString()}, reviewAddressed: ${reviewAddressed.toString()}, reviewLocation: ${reviewLocation.toString()}, reviewSelect: ${reviewSelect.toString()}, reviewHash: ${reviewHash.toString()}, shareTokenFromHash: ${shareTokenFromHash.toString()}, readOnlyBadge: ${readOnlyBadge.toString()}, watchersText: ${watchersText.toString()} })</script>
</body>
</html>`
