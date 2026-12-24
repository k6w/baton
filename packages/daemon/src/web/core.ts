// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * The page's ground floor: escaping, icons and agent logos, storage, who may see the page, the state
 * every other part shares (`W.S`), words for times and amounts, the router and the keyed DOM patch.
 * Returns false when the page can't start (no key yet, or it is pairing).
 */
export function webCore(W) {
  const doc = document
  const { lib } = W
  const $ = (id) => doc.getElementById(id)
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
  const icon = (name, cls) => `<svg class="i${cls ? ` ${cls}` : ""}" aria-hidden="true"><use href="#i-${name}"/></svg>`
  const store = {
    get: (k) => {
      try {
        return JSON.parse(localStorage.getItem(`baton:${k}`))
      } catch (_e) {
        return null
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(`baton:${k}`, JSON.stringify(v))
        return true
      } catch (_e) {
        // full, or not allowed
        return false
      }
    },
  }
  window.addEventListener("error", (e) => {
    doc.documentElement.setAttribute("data-error", String(e.message))
  })

  // ── access ──
  /** Baton's logo as the page drew it (the gate screens replace the page). */
  const TILE = doc.querySelector(".tile")?.outerHTML || ""
  function gate(title, body) {
    doc.body.innerHTML = `<div class="gate"><div class="pane">${TILE}<h1>${title}</h1><p>${body}</p></div></div>`
  }
  const TOKEN_KEY = `baton-token:${location.host}`
  // a pairing link (QR code, desktop shortcut): trade its one-time code for this device's own key, then start over.
  // A browser whose key already has full control keeps it: opening the shortcut again must not add another device
  const pm = /[#&]p=([^&]+)/.exec(location.hash)
  if (pm) {
    history.replaceState(null, "", `${location.pathname}#/`)
    gate("Pairing this device", "Getting it its own key.")
    let had = ""
    try {
      had = localStorage.getItem(TOKEN_KEY) || ""
    } catch (_e) {}
    const known = had
      ? fetch("/api/commands", { headers: { Authorization: `Bearer ${had}` } })
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (j) => j?.full === true,
            () => false,
          )
      : Promise.resolve(false)
    const pair = () =>
      fetch("/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: decodeURIComponent(pm[1]) }) })
        .then((r) => r.json().then((j) => (r.ok ? j : Promise.reject(new Error(j.error || `HTTP ${r.status}`)))))
        .then((j) => localStorage.setItem(TOKEN_KEY, j.token))
    known
      .then((ok) => ok || pair())
      .then(() => location.reload())
      .catch((e) => gate("Couldn’t pair this device", esc(e.message)))
    return false
  }
  // a read-only share link (#v=…): kept for this tab only, so it never replaces this device's own key
  const SHARE_KEY = `baton-share:${location.host}`
  const shared = lib.shareTokenFromHash(location.hash)
  if (shared) {
    try {
      sessionStorage.setItem(SHARE_KEY, shared)
    } catch (_e) {}
    history.replaceState(null, "", `${location.pathname}#/`)
  }
  const viewOnly =
    shared ||
    (() => {
      try {
        return sessionStorage.getItem(SHARE_KEY) || ""
      } catch (_e) {
        return ""
      }
    })()
  if (viewOnly) doc.documentElement.classList.add("ro")
  const tm = viewOnly ? null : /[#&]t=([^&]+)/.exec(location.hash)
  if (tm) {
    try {
      localStorage.setItem(TOKEN_KEY, tm[1])
    } catch (_e) {}
    history.replaceState(null, "", `${location.pathname}#/`)
  }
  const token = viewOnly
    ? viewOnly
    : tm
      ? tm[1]
      : (() => {
          try {
            return localStorage.getItem(TOKEN_KEY) || ""
          } catch (_e) {
            return ""
          }
        })()
  if (!token) {
    gate(
      "Open the link from Baton",
      "Run <b>baton web</b> (or <b>/web</b> in the app) and scan its QR code, or open the link it shows. It pairs this device once.",
    )
    return false
  }

  // ── state ──
  const parseRoute = () => {
    const m = /^#\/(\w+)(?:\/([\w-]+))?/.exec(location.hash)
    return m ? { name: m[1], id: m[2] || "" } : { name: "", id: "" }
  }
  const S = {
    view: null,
    feeds: {},
    skew: 0,
    /** connecting · live · offline */
    conn: "connecting",
    route: parseRoute(),
    /** The conversation "Chat" goes back to: an agent's id, or "" for the lead's. */
    chat: "",
    open: new Set(store.get("open") || []),
    shut: new Set(),
    /** Bumped when something other than the data changes how a conversation is drawn. */
    ui: 0,
    /** Show Baton's coordination calls in conversations. */
    coord: store.get("coord") === true,
    /** Thoughts open and tool calls expanded with all their output. */
    verbose: store.get("verbose") === true,
    dismissed: new Set(store.get("dismissed") || []),
    /** The question or approval above the composer, folded to one line. */
    /** Decisions folded or opened by hand above the composer: request → folded. */
    askFolds: {},
    /** Answers being put together, per question request: { [qi]: { picked: [labels], other: bool, text } } */
    qd: {},
    /** Which question of a request is showing. */
    qstep: {},
    /** Question requests being sent (their buttons wait). */
    qsending: new Set(),
    me:
      store.get("name") ||
      (() => {
        try {
          return localStorage.getItem("baton-name") || ""
        } catch (_e) {
          return ""
        }
      })(),
    sent: store.get("sent") || [],
    /** Diff review per agent (see rvState). */
    rv: {},
    hist: -1,
    draft: "",
    /** How a message reaches a working agent: queue (when its turn ends) · steer (into it) · interrupt (stop it first). */
    delivery: "queue",
    /** Who a message goes to when it isn't whoever's conversation this is: an agent's id, or "all". */
    to: "",
    /** Efforts set from this page, by agent id (the view doesn't carry them). */
    efforts: {},
    /** Long pastes and text files, as chips beside what you type: { n, text, label }. */
    pastes: [],
    pasteN: 0,
    /** Files picked from @ completion (a message starting with one goes to the lead, not an agent). */
    picked: new Set(),
    files: new Map(),
    sugg: null,
    /** The details sheet is open (narrow screens; wide ones always show it). */
    menu: false,
    announced: 0,
    mem: null,
    planDoc: null,
    /** What commands answered, shown as cards: { id, at, text, state, title, out, ts }. */
    cards: [],
    commands: null,
    catalog: null,
    runs: null,
    /** Every project Baton knows on this computer (only with full control). */
    projects: [],
    runq: "",
    /** Per conversation: the key of the first block drawn (older ones come in as you scroll up). */
    win: {},
  }

  // ── logos ──
  const logoName = (src) => {
    const k = Object.keys(lib.LOGO_OF).find((c) => String(src || "").indexOf(c) === 0)
    return k ? lib.LOGO_OF[k] : ""
  }
  /** A logo by its file name; an agent without one gets a terminal. */
  const glyph = (name) =>
    name && doc.getElementById(`l-${name}`) ? `<svg class="logo" aria-hidden="true"><use href="#l-${name}"/></svg>` : icon("term", "logo")
  /** An agent's own logo (simulated agents take theirs from their name, like claude-1). */
  const logo = (a) => glyph(logoName(a?.adapter === "mock" ? (a?.lead ? "claude" : a?.name) : a?.adapter))
  const agentsAll = () => (S.view ? (S.view.lead ? [S.view.lead] : []).concat(S.view.agents) : [])
  const agentById = (id) => agentsAll().find((a) => a.id === id)
  const agentNamed = (n) => agentsAll().find((a) => (a.lead ? n === "lead" || n === a.name : n === a.name))
  const nameOf = (a) => (a?.lead ? "Lead" : a?.name || "agent")
  /** The logo of whoever `name` is in this run: an agent, the lead, or Baton itself. */
  const logoOf = (name) => {
    const a = agentNamed(name)
    return a ? logo(a) : name === "baton" ? W.MARK : glyph(logoName(name))
  }
  /**
   * What an agent is doing, in one word and one of six states: work · wait (for you) · done · fail · idle · off.
   * Everything that shows an agent takes both from here.
   */
  function stateOf(a) {
    if (a.question) return { s: "wait", word: "Waiting for your answer" }
    if (a.status === "awaiting_approval") return { s: "wait", word: "Needs your approval" }
    if (a.status === "error") return { s: "fail", word: "Failed" }
    if (a.waitingOn) return { s: "idle", word: `Waiting on ${a.waitingOn.name}` }
    if (a.status === "busy") return { s: "work", word: "Working" }
    if (a.status === "starting") return { s: "work", word: "Starting" }
    if (a.status === "sleeping") return { s: "off", word: "Asleep" }
    if (a.status === "exited") return { s: "off", word: "Stopped" }
    return a.toolCalls && !a.lead ? { s: "done", word: "Done" } : { s: "idle", word: "Ready" }
  }
  /** What it is doing right now, said as a sentence. */
  const doing = (a) => {
    const st = stateOf(a)
    if (st.s === "work") return a.activity || a.detail || st.word
    if (st.s === "fail") return a.detail || st.word
    if (st.s === "done") return a.workspace?.files.length && a.workspace.mode === "worktree" ? "Done, ready to merge" : st.word
    return st.word
  }
  /** Logo with the state on its corner. */
  const badge = (a, cls) => {
    const st = stateOf(a)
    const mark = { wait: "?", done: icon("ok"), fail: "!" }[st.s] || ""
    return `<span class="ab ${st.s}${cls ? ` ${cls}` : ""}" aria-hidden="true">${logo(a)}${mark ? `<i>${mark}</i>` : ""}</span>`
  }

  // ── words ──
  const now = () => Date.now() + S.skew
  function ago(ts) {
    const s = Math.max(0, Math.round((now() - ts) / 1000))
    if (s < 45) return "now"
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`
    if (s < 86400) return `${Math.round(s / 3600)}h`
    return `${Math.round(s / 86400)}d`
  }
  function dur(ms) {
    const s = Math.max(0, Math.floor(ms / 1000))
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    if (m < 60) return `${m}m ${s % 60 < 10 ? "0" : ""}${s % 60}s`
    return `${Math.floor(m / 60)}h ${m % 60}m`
  }
  // clocks are filled by tick(): the HTML stays the same from second to second, so nothing is redrawn under the pointer
  const stamp = (ts) => `<time data-ago="${ts}" title="${esc(new Date(ts).toLocaleString())}"></time>`
  const since = (ts) => `<span class="num" data-since="${ts}"></span>`
  const money = (n) => (n >= 100 ? `$${n.toFixed(0)}` : n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? "<$0.01" : "$0")
  const mb = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1)} GB` : `${Math.max(n > 0 ? 1 : 0, Math.round(n / 1024 ** 2))} MB`)
  const count = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n || 0))
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`
  /** "~12m" left: the forecast's ETA, counted from when the view was built. */
  const etaText = (e) => {
    if (!e || e.ms == null) return ""
    const m = Math.round(Math.max(0, e.ms - (now() - (S.view?.now ?? now()))) / 60000)
    return m < 1 ? "<1m" : m < 60 ? `~${m}m` : `~${Math.floor(m / 60)}h ${m % 60}m`
  }
  const delta = (added, removed) => `<span class="num delta"><span class="plus">+${count(added)}</span> <span class="minus">−${count(removed)}</span></span>`
  const bar = (p, label, cls) => {
    const pc = Math.round(Math.max(0, Math.min(1, p || 0)) * 100)
    return `<span class="meter${cls ? ` ${cls}` : ""}" role="meter" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pc}"><i style="width:${pc}%"></i></span>`
  }
  /** A path that may be longer than its line: the folder gives way first, the file name stays. */
  const path = (p) => {
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"))
    return `<span class="path" title="${esc(p)}">${i < 0 ? "" : `<i>${esc(p.slice(0, i + 1))}</i>`}<b>${esc(p.slice(i + 1))}</b></span>`
  }

  // ── DOM ──
  function setHTML(el, html) {
    if (el._h === html) return false
    el.innerHTML = html
    el._h = html
    return true
  }
  function make(it) {
    const t = doc.createElement("template")
    t.innerHTML = it.h.trim()
    const el = t.content.firstElementChild || doc.createElement("div")
    el.setAttribute("data-k", it.k)
    el._h = it.h
    return el
  }
  const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
  /** Watching through a read-only share link (the page marks it on <html>). */
  const watching = () => doc.documentElement.classList.contains("ro")
  /**
   * Keyed patch: only rows whose HTML changed are replaced, so live updates never reset scrolling, text
   * selection or what you've expanded. With `anim`, new rows rise in and cards that go away fade out (`.leaving`).
   */
  function patch(box, items, anim) {
    const old = new Map()
    for (let c = box.firstElementChild; c; c = c.nextElementSibling) if (!c.classList.contains("leaving")) old.set(c.getAttribute("data-k"), c)
    const skip = (el) => {
      while (el?.classList.contains("leaving")) el = el.nextElementSibling
      return el
    }
    let prev = null
    let fresh = 0
    for (const it of items) {
      let el = old.get(it.k)
      if (el) {
        old.delete(it.k)
        const typing = doc.activeElement?.matches?.("input[type=text], input[type=search], textarea") && el.contains(doc.activeElement)
        if (el._h !== it.h && !typing) {
          const n = make(it)
          el.replaceWith(n)
          el = n
        }
      } else {
        el = make(it)
        if (anim) enter(el, fresh++)
      }
      const want = skip(prev ? prev.nextElementSibling : box.firstElementChild)
      if (el !== want) box.insertBefore(el, want)
      prev = el
    }
    old.forEach((el) => {
      if (anim && el.matches(".need") && !calm()) leave(el)
      else el.remove()
    })
  }
  function enter(el, n) {
    el.classList.add("enter")
    el.style.setProperty("--i", String(Math.min(n, 5)))
    setTimeout(() => {
      el.classList.remove("enter")
      el.style.removeProperty("--i")
    }, 700)
  }
  function leave(el) {
    el.removeAttribute("data-k")
    el.style.height = `${el.offsetHeight}px`
    el.classList.add("leaving")
    void el.offsetHeight
    for (const p of ["height", "marginTop", "marginBottom", "paddingTop", "paddingBottom"]) el.style[p] = "0px"
    setTimeout(() => el.remove(), 420)
  }
  /** Is a section open? What you opened or closed by hand wins over its default. */
  const isOpen = (key, dflt) => S.open.has(key) || (!S.shut.has(key) && !!dflt)
  function toggle(key, el) {
    const shown = el?.hasAttribute("aria-expanded") ? el.getAttribute("aria-expanded") === "true" : S.open.has(key)
    S[shown ? "open" : "shut"].delete(key)
    S[shown ? "shut" : "open"].add(key)
    store.set("open", Array.from(S.open).slice(-300))
    S.ui++
    W.render()
  }

  /** Below 900 px the page is a phone's (tab bar); below 1240 px the details are a sheet. */
  const phone = () => window.matchMedia("(max-width: 899px)").matches
  const narrow = () => window.matchMedia("(max-width: 1239px)").matches

  Object.assign(W, { doc, $, esc, icon, store, gate, TOKEN_KEY, SHARE_KEY, viewOnly, token, parseRoute, S, glyph, logo, logoName, logoOf, agentsAll })
  Object.assign(W, { agentById, agentNamed, nameOf, stateOf, doing, badge, now, ago, dur, stamp, since, money, mb, count, plural, etaText, delta, bar, path })
  Object.assign(W, { setHTML, patch, calm, watching, isOpen, toggle, phone, narrow })
  return true
}
