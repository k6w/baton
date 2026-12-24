// @ts-nocheck — browser code: embedded in the page with toString(), so it runs in the browser
/**
 * The web view's behaviour. Plain DOM, no framework: view functions build HTML strings and a keyed
 * patch replaces only what changed. The parts are functions of their own that share one object, `W`
 * (each takes what it needs from it and adds what it offers). Every one is embedded in the page with
 * toString(), so none may reference anything outside itself; what they need from here comes in `W.lib`.
 */
import { webActions } from "./actions.ts"
import { webAsk } from "./ask.ts"
import { webComposer } from "./composer.ts"
import { webCore } from "./core.ts"
import { webDictate } from "./dictate.ts"
import { webFeed } from "./feed.ts"
import { webLive } from "./live.ts"
import { webNet } from "./net.ts"
import { webNotify } from "./notify.ts"
import { webPanels } from "./panels.ts"
import { webPickers } from "./pickers.ts"
import { webUsage } from "./usage.ts"
import { webViews } from "./views.ts"

/** Last part: the router, drawing the page, clocks, and the start. */
export function webBoot(W) {
  const { S, $, doc, esc, plural } = W

  /** The agent whose conversation is open (the lead's, on its own page). */
  W.chatAgent = () => (S.route.name === "agent" ? W.agentById(S.route.id) : S.route.name === "lead" ? S.view?.lead : null)
  function go(name, id) {
    const h = `#/${name}${id ? `/${id}` : ""}`
    if (location.hash !== h) history.pushState(null, "", h)
    leave()
    S.route = { name, id: id || "" }
    S.menu = false
    arrive()
  }
  /** Where you were in each view, so coming back to it finds the same place. */
  const places = new Map()
  const placeOf = () => S.route.name + S.route.id
  function leave() {
    // a dialog belongs to the page it was opened on (the first question, your name, stays until it's answered)
    if (!$("layer").querySelector("[data-keep]")) W.closeLayer(true)
    // who a message goes to is a choice for the conversation you made it in
    S.to = ""
    W.endSearch()
    W.liveLeave()
    const sc = $("scroll")
    places.set(placeOf(), atEnd(sc) ? -1 : sc.scrollTop)
    W.leaveDictation?.()
  }
  function arrive() {
    const at = places.get(placeOf())
    const chat = S.route.name === "lead" || S.route.name === "agent"
    render(true)
    $("scroll").scrollTop = at !== undefined && at >= 0 ? at : chat ? 1e9 : 0
  }
  window.addEventListener("popstate", () => {
    leave()
    S.route = W.parseRoute()
    arrive()
  })
  const atEnd = (sc) => sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120

  // ── drawing ──
  /** Several updates in one frame draw once; a hidden tab draws now and then, for its title. */
  let due = false
  function draw() {
    if (due) return
    due = true
    const run = () => {
      due = false
      safeRender()
    }
    if (doc.visibilityState === "visible") requestAnimationFrame(run)
    else setTimeout(run, 1000)
  }
  /** A drawing bug must not look like a lost connection (and retry forever): show it, keep going. */
  function safeRender() {
    try {
      render()
    } catch (e) {
      doc.documentElement.setAttribute("data-error", String(e?.stack || e))
      const c = $("content")
      if (c && !c.firstElementChild) c.innerHTML = `<div class="line err">Couldn’t show this view: ${esc(e?.message)}</div>`
    }
  }
  const VIEWS = {
    inbox: () => W.inboxView(),
    agents: () => W.teamView(),
    changes: () => W.changesView(),
    plan: () => W.planView(),
    activity: () => W.activityView(),
    history: () => W.historyView(),
    diff: () => W.diffView(S.route.id),
    live: () => W.liveView(),
    usage: () => W.usageView(),
  }
  function render(moved) {
    W.drawConn()
    if (!S.view) return
    if (!S.route.name || (S.route.name === "agent" && !W.agentById(S.route.id)))
      S.route = { name: S.view.lead || !S.view.agents.length ? "lead" : "agents", id: "" }
    if (S.route.name === "agent" && S.route.id === S.view.lead?.id) S.route = { name: "lead", id: "" }
    if (S.route.name === "lead" || S.route.name === "agent") S.chat = S.route.id
    const n = W.needs()
    W.tab()
    if (n > S.announced) W.setHTML($("announce"), `${plural(n, "thing")} need${n === 1 ? "s" : ""} you`)
    S.announced = n

    const sc = $("scroll")
    const place = placeOf()
    const content = $("content")
    const switched = content.dataset.route !== place
    const stick = moved || switched || atEnd(sc)
    W.sidebar()
    W.header()
    W.inspector()
    W.tabbar()
    W.menuSheet()
    W.banner()
    const a = W.chatAgent()
    let rows = []
    if (a) rows = W.feedView(a, stick)
    // a new chat: the lead starts with your first message
    else if (S.route.name === "lead" && !S.view.agents.length) rows = W.welcome()
    else if (S.route.name === "lead")
      rows = W.empty(
        "The lead hasn’t started",
        "It starts with your first message, unless it’s turned off in the config. You can also message an agent directly.",
      )
    else {
      rows = (VIEWS[S.route.name] || VIEWS.inbox)()
      // what a command answered on a page that isn't a conversation goes to its top
      const cards = S.cards.filter((c) => c.at === S.route.name).reverse()
      rows = cards.map((c) => ({ k: c.id, h: `<div class="blk">${W.card(c)}</div>` })).concat(rows)
    }
    if (switched) {
      content.innerHTML = ""
      content.dataset.route = place
    }
    $("app").dataset.view = a ? "chat" : S.route.name
    // a new view is just there; on a view you're watching, new rows come in one by one
    W.patch(content, rows, !switched)
    if (S.route.name === "live") W.liveFill()
    // you write in a conversation; every other page has the room to itself
    $("composer").hidden = !(a || S.route.name === "lead")
    W.askDock()
    W.target()
    if (a && stick) sc.scrollTop = sc.scrollHeight
    $("jump").hidden = !a || atEnd(sc)
    tick()
  }
  $("scroll").addEventListener(
    "scroll",
    () => {
      const sc = $("scroll")
      const a = W.chatAgent()
      $("jump").hidden = !a || atEnd(sc)
      if (a && sc.scrollTop < 400 && S.win[a.id]?.hidden) W.earlier(a.id)
    },
    { passive: true },
  )
  $("jump").addEventListener("click", () => {
    const a = W.chatAgent()
    // back at the end: the long tail above goes out of the page again
    if (a && S.win[a.id]) S.win[a.id] = { from: "", more: 0 }
    render(true)
  })

  // live clocks, without redrawing anything
  function tick() {
    for (const el of doc.querySelectorAll("[data-since]")) {
      const t = W.dur(W.now() - Number(el.dataset.since))
      if (el.textContent !== t) el.textContent = t
    }
    for (const el of doc.querySelectorAll("time[data-ago]")) {
      const t = W.ago(Number(el.dataset.ago))
      if (el.textContent !== t) el.textContent = t
    }
  }
  setInterval(tick, 1000)
  // a dock that grows or a keyboard that opens must not hide the end of what you're reading
  let end = true
  $("scroll").addEventListener("scroll", () => (end = atEnd($("scroll"))), { passive: true })
  new ResizeObserver(() => {
    if (W.chatAgent() && end) $("scroll").scrollTop = 1e9
  }).observe($("scroll"))

  Object.assign(W, { go, render, draw })
  const start = () => {
    W.connect()
    W.loadCommands()
  }
  render()
  if (S.me || W.viewOnly) start()
  else W.askName(start)
}

const PARTS = [webCore, webNet, webFeed, webAsk, webViews, webLive, webUsage, webNotify, webPanels, webActions, webPickers, webComposer, webDictate, webBoot]

/** The page's script, as text: every part in order, sharing `W`; the first may stop the start (no key yet, pairing). */
export function clientSource(lib) {
  return `const W = { lib: ${lib} };
W.mdToHtml = W.lib.mdToHtml;
W.MARK = document.querySelector(".tile")?.innerHTML || "";
for (const part of [${PARTS.map((p) => p.toString()).join(",\n")}]) if (part(W) === false) break;`
}
