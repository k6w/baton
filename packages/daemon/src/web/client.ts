// @ts-nocheck — browser code: embedded in the page with toString(), so it runs in the browser
// and must not reference anything outside itself (the page passes in the Markdown renderer).
/**
 * The web view's behaviour. Plain DOM, no framework: a render function builds HTML strings,
 * and a keyed patch only replaces what changed, so live updates (a few a second) never reset
 * scrolling, text selection or what you've expanded.
 * `lib` brings the pure helpers from ./compose.ts: fuzzyMatch, highlight, the paste chips and tabFor.
 */
export function webClient(mdToHtml, lib) {
  const doc = document
  /** Baton's mark, as the page drew it in the sidebar (the gate screens replace the page). */
  const MARK = doc.querySelector(".mark")?.innerHTML || ""
  const $ = (id) => doc.getElementById(id)
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c])
  const icon = (name, cls) => `<svg class="i${cls ? ` ${cls}` : ""}"><use href="#i-${name}"/></svg>`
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
      } catch (_e) {}
    },
  }
  window.addEventListener("error", (e) => {
    doc.documentElement.setAttribute("data-error", String(e.message))
  })
  /** A drawing bug must not look like a lost connection (and retry forever): show it, keep going. */
  function safeRender() {
    try {
      render()
    } catch (e) {
      doc.documentElement.setAttribute("data-error", String(e?.stack ? e.stack : e))
      const c = doc.getElementById("content")
      if (c && !c.firstElementChild) c.innerHTML = `<div class="alert err">Couldn't show this view: ${esc(e?.message)}</div>`
    }
  }

  // ── access ──
  const TOKEN_KEY = `baton-token:${location.host}`
  // a scanned pairing QR code: trade its one-time code for this device's own key, then start over
  const pm = /[#&]p=([^&]+)/.exec(location.hash)
  if (pm) {
    history.replaceState(null, "", `${location.pathname}#/`)
    gate("Pairing…", "Getting this device its own key.")
    fetch("/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: decodeURIComponent(pm[1]) }) })
      .then((r) => r.json().then((j) => (r.ok ? j : Promise.reject(new Error(j.error || `HTTP ${r.status}`)))))
      .then((j) => {
        localStorage.setItem(TOKEN_KEY, j.token)
        location.reload()
      })
      .catch((e) => gate("Couldn't pair this device", esc(e.message)))
    return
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
  if (!token)
    return gate(
      "Open the link from Baton",
      "Run <b>baton web</b> (or <b>/web</b> in the app) and scan its QR code, or open the link it shows. It pairs this device once.",
    )

  function gate(title, body) {
    doc.body.innerHTML = `<div class="gate"><div class="card"><div class="mark">${MARK}</div><h3 style="margin:0 0 6px">${title}</h3><p class="dim" style="margin:0">${body}</p></div></div>`
  }

  // ── state ──
  const S = {
    view: null,
    feeds: {},
    skew: 0,
    conn: "connecting",
    route: parseRoute(),
    open: new Set(store.get("open") || []),
    shut: new Set(),
    coord: store.get("coord") === true,
    filter: store.get("filter") || "all",
    dismissed: new Set(store.get("dismissed") || []),
    /** Answers being put together, per question request: { [qi]: { picked: [labels], other: bool, text } } */
    qd: {},
    /** Question requests being sent (their buttons wait). */
    qsending: new Set(),
    details: false,
    me:
      store.get("name") ||
      (() => {
        // the name the previous page kept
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
    /** What you were typing before ↑ went into the history: ↓ past the newest brings it back. */
    draft: "",
    /** Thoughts open and tool calls expanded with all their output. */
    verbose: store.get("verbose") === true,
    /** How a message reaches a busy agent: auto (steer when it can) · steer · queue (until its turn ends). */
    delivery: "auto",
    /** Long pastes collapsed into chips in the composer: { n, text }. */
    pastes: [],
    pasteN: 0,
    /** Files picked from @ completion (a message starting with one goes to the lead, not an agent). */
    picked: new Set(),
    /** @path completions by query, and the query being fetched. */
    files: new Map(),
    sugg: null,
    menu: false,
    announced: 0,
    /** The Memory panel's numbers (GET /api/memory, every 10 s while the run details show). */
    mem: null,
    /** The team's PLAN doc (GET /api/plan-doc while the Plan tab shows). */
    planDoc: null,
  }
  const COLORS = {
    claude: "#e08a63",
    codex: "#e6e6e6",
    opencode: "#f5b14a",
    gemini: "#6aa0ff",
    cursor: "#b39dfa",
    copilot: "#7bd88f",
    goose: "#ff8a7a",
    qwen: "#9a83ff",
    amp: "#f7b84b",
    kimi: "#7ad7f0",
    baton: "#ff7b3a",
    mock: "#9a9a9a",
  }
  const color = (adapter) => {
    const k = Object.keys(COLORS).find((c) => String(adapter || "").indexOf(c) === 0)
    return COLORS[k] || "#8fa3bf"
  }
  /** Two letters per adapter (simulated agents take their persona from their name, like claude-1). */
  const ABBR = { claude: "Cl", codex: "Cx", gemini: "Ge", opencode: "Oc", cursor: "Cu", copilot: "Co", goose: "Go", qwen: "Qw", amp: "Am", kimi: "Ki" }
  const kindOf = (a) => {
    const src = a?.adapter === "mock" ? a?.name : a?.adapter
    return Object.keys(ABBR).find((c) => String(src || "").indexOf(c) === 0) || ""
  }
  /**
   * An agent's mark: its adapter's two letters in the adapter's colour (the lead gets the baton),
   * with its live status as a dot on the corner. It always sits next to the agent's name.
   */
  const face = (a, lead, size) => {
    const isLead = lead || a?.lead
    const k = kindOf(a)
    const st = a?.question ? "q" : a?.status || ""
    const inner = isLead ? MARK : esc(k ? ABBR[k] : (a?.name || "?").slice(0, 2))
    const tip = isLead ? "lead" : [a?.adapter, a?.model].filter(Boolean).join(" · ")
    return `<span class="am${isLead ? " lead" : ""}${size ? ` ${size}` : ""}" style="--c:${isLead ? "var(--accent)" : color(k || a?.adapter)}" title="${esc(tip)}" aria-hidden="true">${inner}${st ? `<i class="led ${esc(st)}"></i>` : ""}</span>`
  }

  // ── time ──
  const now = () => Date.now() + S.skew
  function ago(ts) {
    const s = Math.max(0, Math.round((now() - ts) / 1000))
    if (s < 45) return "now"
    if (s < 3600) return `${Math.round(s / 60)}m`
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
  const _clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  // clocks are filled by tick(): the HTML stays the same from second to second, so nothing is redrawn under the pointer
  const stamp = (ts) => `<time data-ago="${ts}" title="${esc(new Date(ts).toLocaleString())}"></time>`
  const since = (ts, cls) => `<span${cls ? ` class="${cls}"` : ""} data-since="${ts}"></span>`
  const money = (n) => (n >= 100 ? `$${n.toFixed(0)}` : n >= 0.01 ? `$${n.toFixed(2)}` : n > 0 ? "<$0.01" : "$0")
  const mb = (n) =>
    n >= 10 * 1024 ** 3
      ? `${(n / 1024 ** 3).toFixed(0)} GB`
      : n >= 1024 ** 3
        ? `${(n / 1024 ** 3).toFixed(1)} GB`
        : `${Math.max(n > 0 ? 1 : 0, Math.round(n / 1024 ** 2))} MB`
  const spark = (h) => {
    const max = Math.max(0, ...h)
    return h.map((v) => (max > 0 ? "▁▂▃▄▅▆▇█"[Math.min(7, Math.round((v / max) * 7))] : " ")).join("")
  }
  const count = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n || 0))
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`
  /** "~12m" left: the forecast's ETA, counted from when the view was built. */
  const etaText = (e) => {
    if (!e || e.ms == null) return ""
    const m = Math.round(Math.max(0, e.ms - (now() - (S.view?.now ?? now()))) / 60000)
    return m < 1 ? "<1m" : m < 60 ? `~${m}m` : `~${Math.floor(m / 60)}h ${m % 60}m`
  }

  // ── routes: #/inbox · #/lead · #/agents · #/agent/<id> · #/activity · #/changes ──
  function parseRoute() {
    const m = /^#\/(\w+)(?:\/([\w-]+))?/.exec(location.hash)
    if (!m) return { name: "", id: "" }
    return { name: m[1], id: m[2] || "" }
  }
  function go(name, id) {
    const h = `#/${name}${id ? `/${id}` : ""}`
    if (location.hash !== h) history.pushState(null, "", h)
    S.route = { name: name, id: id || "" }
    S.details = false
    S.menu = false
    render(true)
    $("scroll").scrollTop = name === "lead" || name === "agent" ? 1e9 : 0
  }
  window.addEventListener("popstate", () => {
    S.route = parseRoute()
    render(true)
  })

  // ── network ──
  function api(path, body) {
    if (viewOnly && body) return Promise.reject(new Error("This is a read-only link: you can watch the run, not act on it."))
    return fetch(path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", "X-Baton-User": encodeURIComponent(S.me || "web") },
      body: body ? JSON.stringify(body) : undefined,
    }).then((r) =>
      r.json().then((j) => {
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
        return j
      }),
    )
  }
  function act(path, body, ok) {
    return api(path, body).then(
      (r) => {
        const msg = typeof ok === "function" ? ok(r) : ok
        if (msg) toast(msg)
        return r
      },
      (e) => {
        toast(e.message, "err")
      },
    )
  }
  let backoff = 600
  function connect() {
    fetch("/api/stream", { headers: { Authorization: `Bearer ${token}`, "X-Baton-User": encodeURIComponent(S.me || "web") } })
      .then((res) => {
        if (viewOnly && (res.status === 401 || res.status === 429)) {
          if (res.status === 401)
            try {
              sessionStorage.removeItem(SHARE_KEY)
            } catch (_e) {}
          return res
            .json()
            .catch(() => ({}))
            .then((j) =>
              res.status === 401
                ? gate("This link has ended", "It expired or was revoked. Ask whoever shared it for a new one.")
                : gate("This link is open in too many places", esc(j.error || "Close it somewhere else, or ask for a new link.")),
            )
        }
        if (res.status === 401) {
          try {
            localStorage.removeItem(TOKEN_KEY)
          } catch (_e) {}
          gate("This device was signed out", "Its access key was revoked or replaced. Run <b>baton web</b> and scan the QR code to pair it again.")
          return
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        S.conn = "live"
        backoff = 600
        // a fresh connection sends every feed again: replace them when the first view arrives
        let fresh = true
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = ""
        const pump = () =>
          reader.read().then((r) => {
            if (r.done) throw new Error("closed")
            buf += dec.decode(r.value, { stream: true })
            let i = buf.indexOf("\n")
            let got = false
            while (i >= 0) {
              const line = buf.slice(0, i)
              buf = buf.slice(i + 1)
              if (line.trim()) {
                const v = JSON.parse(line)
                if (fresh) S.feeds = {}
                fresh = false
                for (const k in v.feeds) S.feeds[k] = v.feeds[k]
                S.view = v
                S.skew = v.now - Date.now()
                // watching through a share link: you are who it was made for
                if (v.access) {
                  doc.documentElement.classList.add("ro")
                  S.me = v.access.name
                }
                got = true
              }
              i = buf.indexOf("\n")
            }
            if (got) safeRender()
            return pump()
          })
        safeRender()
        return pump()
      })
      .catch(() => {
        if (S.conn !== "connecting") {
          S.conn = "offline"
          safeRender()
        }
        setTimeout(connect, backoff)
        backoff = Math.min(backoff * 2, 8000)
      })
  }

  // ── DOM patching ──
  function setHTML(el, html) {
    if (el._h !== html) {
      el.innerHTML = html
      el._h = html
    }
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
   * Keyed patch. With `anim`, rows that are new to this list come in with a short stagger
   * (`.enter`, timed by --i), and cards that go away fade out before their gap closes
   * (`.leaving`). Rows that only changed are swapped in place, never re-animated.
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
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      let el = old.get(it.k)
      if (el) {
        old.delete(it.k)
        const typing = doc.activeElement?.matches?.("input[type=text], textarea") && el.contains(doc.activeElement)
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
      if (anim && el.matches(".card") && !calm()) leave(el)
      else el.remove()
    })
  }
  /** A new row: rise and fade in, a beat after the one before it (the first five, then together). */
  function enter(el, n) {
    el.classList.add("enter")
    el.style.setProperty("--i", String(Math.min(n, 5)))
    setTimeout(() => {
      el.classList.remove("enter")
      el.style.removeProperty("--i")
    }, 700)
  }
  /** A row that went away: it fades where it is while the space it took closes. */
  function leave(el) {
    el.removeAttribute("data-k")
    el.style.height = `${el.offsetHeight}px`
    el.classList.add("leaving")
    void el.offsetHeight
    el.style.height = "0px"
    el.style.marginTop = "0px"
    el.style.marginBottom = "0px"
    el.style.paddingTop = "0px"
    el.style.paddingBottom = "0px"
    setTimeout(() => el.remove(), 420)
  }

  // ── what's what ──
  const agentsAll = () => {
    const v = S.view
    if (!v) return []
    return (v.lead ? [v.lead] : []).concat(v.agents)
  }
  const agentById = (id) => agentsAll().find((a) => a.id === id)
  const STATUS = {
    starting: "starting",
    ready: "idle",
    busy: "working",
    awaiting_approval: "needs approval",
    sleeping: "sleeping",
    error: "error",
    exited: "stopped",
  }
  // an agent waiting on its own question reports awaiting_approval: it is asking, not asking permission
  const statusText = (a) => (a.question ? "waiting for you" : a.waitingOn ? `waiting on ${a.waitingOn.name}` : STATUS[a.status] || a.status)
  const needs = () => (S.view ? S.view.attention.filter((a) => a.kind !== "ready" && !S.dismissed.has(dkey(a))).length : 0)
  const withChanges = () => (S.view ? S.view.agents.filter((a) => a.workspace?.files.length) : [])
  function defaultRoute() {
    if (!S.view) return "lead"
    if (needs()) return "inbox"
    return S.view.lead ? "lead" : "agents"
  }

  // ── conversation ──
  const TK = { read: "read", edit: "edit", delete: "delete", move: "edit", search: "search", execute: "term", think: "think", fetch: "fetch", other: "tool" }
  function toolIcon(t) {
    if (t.coord)
      return t.verb === "Message" ? "msg" : t.verb === "Wait for results" || t.verb === "Check inbox" ? "wait" : t.verb === "Merge" ? "merge" : "agents"
    const byVerb = {
      Run: "term",
      Read: "read",
      Edit: "edit",
      Write: "write",
      Delete: "delete",
      Search: "search",
      "Find files": "search",
      "Search the web": "web",
      Fetch: "fetch",
      Check: "check",
    }
    return byVerb[t.verb] || TK[t.tk] || "tool"
  }
  const unesc = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e])
  /** Markdown, with each code block under a header: its language and a Copy button. */
  function md(text) {
    return mdToHtml(text).replace(
      /<pre(?: data-lang="([^"]*)")?><code>([\s\S]*?)<\/code><\/pre>/g,
      (_m, lang, body) =>
        `<div class="code"><div class="code-h"><span>${lang || "text"}</span><button class="btn sm ghost copy" data-copy-pre type="button" aria-label="Copy code">${icon("copy", "xs")}Copy</button></div>` +
        `<pre${lang ? ` data-lang="${lang}"` : ""}><code>${lang ? lib.highlight(unesc(body), unesc(lang)) : body}</code></pre></div>`,
    )
  }
  function isOpen(key, dflt) {
    if (S.open.has(key)) return true
    if (S.shut.has(key)) return false
    return !!dflt
  }
  function toolBody(t) {
    let h = ""
    ;(t.diffs || []).forEach((d) => {
      h +=
        '<div class="diff"><div class="diff-h">' +
        icon("edit", "xs") +
        '<span class="path">' +
        esc(d.path) +
        '</span><span class="plus num">+' +
        d.added +
        '</span><span class="minus num">−' +
        d.removed +
        '</span></div><div class="diff-l">' +
        d.lines.map((l) => `<div class="${l[0]}" data-s="${l[0] === "a" ? "+" : l[0] === "d" ? "−" : ""}">${esc(l[1]) || " "}</div>`).join("") +
        "</div>" +
        (d.more ? `<div class="diff-more">${plural(d.more, "more line")}</div>` : "") +
        "</div>"
    })
    if (t.output) {
      const lines = t.output.split("\n")
      const full = S.verbose || isOpen(`full:${t.id}`)
      const shown = full || lines.length <= 60 ? t.output : lines.slice(-60).join("\n")
      h +=
        '<div class="term"><pre>' +
        esc(shown) +
        '</pre><div class="tf">' +
        (t.exit != null ? `<span class="chip ${t.exit === 0 ? "ok" : "err"}">exit ${esc(t.exit)}</span>` : "") +
        (lines.length > 60 && !full
          ? `<button class="btn sm ghost" data-toggle="${esc(`full:${t.id}`)}">Show all ${lines.length} lines</button>`
          : "<span></span>") +
        '<button class="btn sm ghost" data-copy="' +
        esc(t.id) +
        '" type="button">' +
        icon("copy", "xs") +
        " Copy</button></div></div>"
    } else if (!(t.diffs || []).length && t.summary) h += `<div class="dim" style="font-size:12.5px">${esc(t.summary)}</div>`
    if (!h) h = `<div class="faint" style="font-size:12.5px">${t.status === "in_progress" || t.status === "pending" ? "running…" : "no output"}</div>`
    return h
  }
  function toolRow(t) {
    const st =
      (t.status === "completed" ? icon("ok", "sm") : t.status === "failed" ? icon("x", "sm") : '<span class="spin"></span>') +
      `<span class="sr">${t.status === "completed" ? "done" : t.status === "failed" ? "failed" : "running"}</span>`
    const diff = (t.diffs || []).reduce((s, d) => [s[0] + d.added, s[1] + d.removed], [0, 0])
    const sum = diff[0] || diff[1] ? `<span class="plus num">+${diff[0]}</span> <span class="minus num">−${diff[1]}</span>` : t.summary ? esc(t.summary) : ""
    const expandable = !t.coord || t.output
    const open = isOpen(`t:${t.id}`, S.verbose && expandable)
    return (
      '<div class="tl ' +
      esc(t.status) +
      (t.coord ? " coord" : "") +
      '"><button class="tl-h" ' +
      (expandable ? `data-toggle="${esc(`t:${t.id}`)}" aria-expanded="${open}"` : "") +
      ' type="button" title="' +
      esc(t.verb + (t.target ? ` ${t.target}` : "")) +
      '"><span class="ico">' +
      icon(toolIcon(t), "sm") +
      '</span><span class="tl-verb">' +
      esc(t.verb) +
      "</span>" +
      (t.target ? `<span class="tl-tgt">${esc(t.target)}</span>` : '<span class="tl-tgt"></span>') +
      (sum ? `<span class="tl-sum">${sum}</span>` : "") +
      '<span class="tl-st ' +
      esc(t.status) +
      '">' +
      st +
      "</span></button>" +
      (open ? `<div class="tl-b">${toolBody(t)}</div>` : "") +
      "</div>"
    )
  }
  function toolGroup(run, live) {
    const shown = S.coord ? run : run.filter((t) => !t.coord)
    const coord = run.length - shown.length
    if (!shown.length)
      return `<div class="note"><span>${icon("agents", "xs")} ${plural(coord, "coordination call")} · <a href="#" data-coord>show</a></span></div>`
    if (shown.length === 1 && !coord) return `<div class="tools">${toolRow(shown[0])}</div>`
    const key = `g:${run[0].id}`
    const failed = shown.filter((t) => t.status === "failed").length
    const running = shown.some((t) => t.status === "in_progress" || t.status === "pending")
    const by = {}
    shown.forEach((t) => {
      const v = t.coord
        ? "coordination"
        : t.verb === "Run" || t.verb === "Check"
          ? "command"
          : t.verb === "Read"
            ? "read"
            : t.verb === "Edit" || t.verb === "Write"
              ? "edit"
              : /search/i.test(t.verb)
                ? "search"
                : t.verb === "Fetch"
                  ? "fetch"
                  : "step"
      by[v] = (by[v] || 0) + 1
    })
    const words = Object.keys(by)
      .map((k) => plural(by[k], k === "search" ? "search" : k).replace("searchs", "searches"))
      .join(" · ")
    // collapsed to one line by default (verbose opens everything); while it runs, the line says what it's doing
    const open = isOpen(key, S.verbose)
    const cur = !open && live && running ? shown.filter((t) => t.status === "in_progress" || t.status === "pending").pop() : null
    return (
      '<div class="tools' +
      (open ? " open" : "") +
      '"><button class="tools-h" data-toggle="' +
      esc(key) +
      '" type="button" aria-expanded="' +
      open +
      '">' +
      icon("chev", "xs chev") +
      (running ? '<span class="spin"></span>' : "") +
      "<span>" +
      esc(words) +
      "</span>" +
      (cur
        ? `<span class="tnow" title="${esc(cur.verb + (cur.target ? ` ${cur.target}` : ""))}">${esc(cur.verb)}${cur.target ? ` <code>${esc(cur.target)}</code>` : ""}</span>`
        : "") +
      '<span class="tsum">' +
      (failed ? `<span class="chip err">${failed} failed</span>` : "") +
      (coord && !S.coord ? `<span class="chip">+${coord} coordination</span>` : "") +
      "</span></button>" +
      (open ? `<div class="tools-b">${shown.map(toolRow).join("")}</div>` : "") +
      "</div>"
    )
  }
  function handoff(it, to) {
    const h = it.h
    const kinds = { result: "Result", message: "Message", chat: "Message", request: "Request", reply: "Reply", system: "Baton" }
    // results and requests carry work; messages, chat and Baton's own notes are the run's background
    const quiet = h.kind !== "result" && h.kind !== "request"
    let chips = ""
    if (h.outcome)
      chips += `<span class="chip ${h.outcome === "ok" ? "ok" : h.outcome === "failed" ? "err" : "warn"}">${h.outcome === "ok" ? `${icon("ok", "xs")} Done` : h.outcome === "failed" ? `${icon("x", "xs")} Failed` : "Interrupted"}</span>`
    if (h.diff) chips += `<span class="chip num"><span class="plus">+${h.diff.added}</span> <span class="minus">−${h.diff.removed}</span></span>`
    if (h.rules)
      chips += `<span class="chip ${h.rules.ok ? "ok" : "err"}" title="${esc(h.rules.ok ? `house rules: ${h.rules.detail}` : h.rules.detail)}">${icon(h.rules.ok ? "ok" : "x", "xs")} rules</span>`
    if (h.unmerged) chips += `<span class="chip acc">${icon("merge", "xs")} to merge</span>`
    const key = `h:${it.id}`
    const long = h.text.length > 1400 || h.text.split("\n").length > 22
    const open = isOpen(key, quiet && S.verbose)
    // chat between agents and Baton's notes: one muted line (who, to whom, how it starts) that opens in place
    if (quiet && !open && !it.full)
      return (
        `<div class="ho quiet line ${esc(h.kind)}"><button type="button" class="ho-line" data-toggle="${esc(key)}" aria-expanded="false" title="Show the whole message">` +
        icon(h.kind === "system" ? "info" : "msg", "xs") +
        `<b>${esc(h.from)}</b>${to ? `<span class="arrow">→</span><b>${esc(to)}</b>` : ""}` +
        `<span class="pv">${esc(h.text.replace(/\s+/g, " ").slice(0, 220))}</span>${stamp(it.ts)}</button></div>`
      )
    const checks = (h.rules && !h.rules.ok ? [{ command: "house rules", ok: false, detail: h.rules.detail }] : [])
      .concat(h.checks || [])
      .map(
        (c) =>
          '<div class="check ' +
          (c.ok ? "ok" : "bad") +
          '">' +
          icon(c.ok ? "ok" : "x", "sm") +
          "<code>" +
          esc(c.command) +
          "</code>" +
          (c.ok ? "" : `<span class="dim" style="margin-left:auto;white-space:nowrap">${esc((c.detail || "").split("\n")[0])}</span>`) +
          "</div>",
      )
      .join("")
    return (
      '<div class="ho ' +
      (quiet ? "quiet " : "") +
      esc(h.kind) +
      " " +
      esc(h.outcome || "") +
      '"><div class="ho-h">' +
      icon(h.kind === "result" ? "check" : h.kind === "system" ? "info" : "msg", "sm") +
      "<b>" +
      esc(h.from) +
      "</b>" +
      (to ? `<span class="arrow">→</span><b>${esc(to)}</b>` : "") +
      '<span class="dim">' +
      esc(kinds[h.kind] || h.kind) +
      "</span>" +
      '<span class="chips">' +
      chips +
      stamp(it.ts) +
      (quiet && !it.full
        ? `<button class="btn sm ghost icon fold" type="button" data-toggle="${esc(key)}" aria-expanded="true" aria-label="Fold to one line">${icon("chev", "xs chev")}</button>`
        : "") +
      "</span></div>" +
      (h.text
        ? `<div class="ho-b"><div class="msg md${long && !open ? " clamp" : ""}">${md(h.text)}</div>${long ? `<button class="btn sm ghost more" type="button" data-toggle="${esc(key)}" aria-expanded="${open}">${open ? "Show less" : "Show all"}</button>` : ""}</div>`
        : "") +
      (checks ? `<div class="checks">${checks}</div>` : "") +
      (it.full
        ? `<div class="ho-full"><span class="dim">${esc(it.full.omitted.toLocaleString("en-US"))} chars clipped</span><button class="btn sm ghost" type="button" data-full="${esc(it.full.msg)}" data-full-result="${esc(it.full.result || "")}" data-full-from="${esc(h.from)}">${icon("chev", "xs")} Open full ${it.full.result ? "result" : "message"}</button></div>`
        : "") +
      "</div>"
    )
  }
  /** A clipped result / message in full, in a scrollable sheet (fetched on demand). */
  function openFull(msg, result, from) {
    api(`/api/full?msg=${encodeURIComponent(msg)}${result ? `&result=${encodeURIComponent(result)}` : ""}`).then(
      (r) => {
        const layer = $("layer")
        const title = `${result ? "Full result" : "Full message"} — ${from || "agent"}`
        layer.innerHTML =
          '<div class="scrim"><div class="dlg full" role="dialog" aria-modal="true" aria-labelledby="full-t"><h3 id="full-t">' +
          esc(title) +
          `</h3><p>${esc(r.text.length.toLocaleString("en-US"))} chars${result ? ` · ${esc(result)}` : ""}</p>` +
          `<div class="msg md full-b">${md(r.text)}</div>` +
          '<div class="acts"><button class="btn ghost" type="button" data-full-copy>Copy</button><button class="btn pri" type="button" data-x>Close</button></div></div></div>'
        const shut = () => {
          closeLayer()
          doc.removeEventListener("keydown", onKey)
        }
        const onKey = (e) => {
          if (e.key === "Escape") shut()
        }
        doc.addEventListener("keydown", onKey)
        layer.querySelector(".scrim").onclick = (e) => {
          if (e.target === e.currentTarget) shut()
        }
        layer.querySelector("[data-x]").onclick = shut
        layer.querySelector("[data-full-copy]").onclick = () => copy(r.text)
        layer.querySelector("[data-x]").focus()
      },
      (e) => toast(e.message, "err"),
    )
  }
  function conversation(items, owner, live) {
    const out = []
    let run = []
    let head = true
    let last = 0
    const who = (ts) => {
      if (!head) return ""
      head = false
      return `<div class="who">${face(owner, owner?.lead)}<b>${esc(owner ? (owner.lead ? "Lead" : owner.name) : "agent")}</b>${owner?.model ? `<span>${esc(owner.model)}</span>` : ""}${stamp(ts)}</div>`
    }
    const flush = (isLast) => {
      if (!run.length) return
      const h = who(run[0].ts) + toolGroup(run, live && isLast)
      out.push({ k: `r:${run[0].id}`, h: `<div class="blk">${h}</div>` })
      run = []
    }
    items.forEach((it, i) => {
      if (last && it.ts - last > 15 * 60 * 1000) {
        flush()
        out.push({
          k: `s:${it.id}`,
          h: `<div class="sep">${esc(new Date(it.ts).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }))}</div>`,
        })
        head = true
      }
      last = it.ts
      if (it.k === "tool") {
        run.push(it)
        return
      }
      flush()
      let h = ""
      if (it.k === "text") {
        if (it.role === "thought") {
          const tk = `th:${it.id}`
          const to = isOpen(tk, S.verbose)
          h =
            '<div class="thought"><button data-toggle="' +
            esc(tk) +
            '" type="button" aria-expanded="' +
            to +
            '">' +
            icon("think", "xs") +
            "<span>Thinking</span>" +
            (to ? "" : `<span class="pv">${esc(it.text.split("\n")[0].slice(0, 140))}</span>`) +
            "</button>" +
            (to ? `<div class="tb md">${md(it.text)}</div>` : "") +
            "</div>"
        } else {
          const mk = `m:${it.id}`
          const long = it.text.length > 2600 || it.text.split("\n").length > 34
          const mo = isOpen(mk)
          h = `${who(it.ts)}<div class="msg md${long && !mo ? " clamp" : ""}">${md(it.text)}</div>${long ? `<button class="btn sm ghost more" type="button" data-toggle="${esc(mk)}" aria-expanded="${mo}">${mo ? "Show less" : "Show all"}</button>` : ""}`
        }
      } else if (it.k === "prompt") {
        h = `<div class="prompt"><div class="ph"><b>${esc(it.from && it.from !== (S.me || "web") ? it.from : "You")}</b>${owner && !owner.lead ? `→ ${esc(owner.name)}` : ""}${stamp(it.ts)}</div><div class="pt">${esc(it.text)}</div></div>`
        head = true
      } else if (it.k === "handoff") {
        h = handoff(it, it.to)
        head = true
      } else if (it.k === "ask") {
        h = `<div class="alert warn">${icon("alert", "sm")}<div><b>Asked:</b> ${esc(it.text)}${it.resolved ? ` <span class="dim">— ${esc(it.resolved)}</span>` : ""}</div></div>`
      } else if (it.k === "question") {
        const open = it.open && S.view.attention.some((a) => a.requestId === it.id)
        h = open
          ? `<div class="qhead">${icon("ask", "sm")}<b>${esc(owner?.lead ? "The lead" : owner?.name || "The agent")} asks you</b></div>${questionCard(it.id, owner?.id, it.questions, owner?.name)}`
          : questionDone(it)
        head = true
      } else if (it.k === "error") h = `<div class="alert err">${icon("alert", "sm")}<div>${esc(it.text)}</div></div>`
      else if (it.k === "note") h = `<div class="note"><span>${esc(it.text)}</span></div>`
      if (h) out.push({ k: `${it.k}:${it.id}`, h: `<div class="blk">${h}</div>` })
      if (i === items.length - 1) head = head || false
    })
    flush(true)
    return out
  }

  // ── questions an agent asks you ──
  const qdraft = (rid, qi) => {
    S.qd[rid] = S.qd[rid] || {}
    S.qd[rid][qi] = S.qd[rid][qi] || { picked: [], other: false, text: "" }
    return S.qd[rid][qi]
  }
  /** One question's answer as the agent gets it: picked labels in option order, your own text last. */
  function qanswer(q, d) {
    const text = (d.text || "").trim()
    if (!q.multiSelect) return d.other ? text : d.picked[0] || ""
    const labels = q.options.map((o) => o.label).filter((l) => d.picked.indexOf(l) >= 0)
    return labels.concat(d.other && text ? [text] : []).join(", ")
  }
  /**
   * A question card: each question with its header chip, the options as big radio / checkbox rows
   * (with what each means), "Other" with a text field, then Send / Decline.
   */
  function questionCard(rid, agentId, questions, who) {
    const busy = S.qsending.has(rid)
    const qs = questions
      .map((q, qi) => {
        const d = qdraft(rid, qi)
        const type = q.multiSelect ? "checkbox" : "radio"
        const name = `q-${esc(rid)}-${qi}`
        const opts = q.options
          .map((o, oi) => {
            const on = d.picked.indexOf(o.label) >= 0
            return (
              `<label class="qopt"><input type="${type}" name="${name}" data-q="${esc(rid)}" data-qi="${qi}" data-oi="${oi}"${on ? " checked" : ""}>` +
              `<span class="qbody"><b>${esc(o.label)}</b>${o.description ? `<span class="qd">${esc(o.description)}</span>` : ""}` +
              (o.preview ? `<pre class="qpre">${esc(o.preview)}</pre>` : "") +
              "</span></label>"
            )
          })
          .join("")
        const other =
          `<label class="qopt qother"><input type="${type}" name="${name}" data-q="${esc(rid)}" data-qi="${qi}" data-oi="other"${d.other ? " checked" : ""} aria-label="Other: write your own answer">` +
          `<span class="qbody"><b>Other</b><input type="text" class="qtext" data-qtext="${esc(rid)}" data-qi="${qi}" value="${esc(d.text)}" placeholder="Write your own answer" aria-label="Your own answer to: ${esc(q.question)}" autocomplete="off"></span></label>`
        return (
          `<fieldset class="qq" data-qset="${esc(rid)}:${qi}"><legend>${q.header ? `<span class="chip">${esc(q.header)}</span>` : ""}<span class="qt">${esc(q.question)}</span></legend>` +
          `<div class="qhint">${q.multiSelect ? "Pick any" : "Pick one"}</div>${opts}${other}</fieldset>`
        )
      })
      .join("")
    const many = questions.length > 1
    return (
      `<div class="qcard" data-qcard="${esc(rid)}">${qs}<div class="acts">` +
      `<button class="btn go" type="button" data-qsend="${esc(rid)}" data-qagent="${esc(agentId)}"${busy ? " disabled" : ""}>${icon("send", "sm")} ${many ? "Send answers" : "Send answer"}</button>` +
      '<span class="spacer"></span>' +
      `<button class="btn ghost bad" type="button" data-qdecline="${esc(rid)}" data-qagent="${esc(agentId)}"${busy ? " disabled" : ""} aria-label="Decline to answer ${esc(who || "the agent")}">Decline</button>` +
      "</div></div>"
    )
  }
  /** An answered (or declined) question in the conversation. */
  function questionDone(it) {
    const rows = it.questions
      .map((q) => {
        const a = it.answers?.[q.question]
        return a ? `<div class="qa"><span class="chip">${esc(q.header || "Answer")}</span><span class="qt">${esc(q.question)}</span><b>${esc(a)}</b></div>` : ""
      })
      .join("")
    const ok = !!rows
    return `<div class="qcard done"><div class="qstate">${icon(ok ? "ok" : "x", "xs")}<span>${esc(ok ? "You answered" : "Not answered")}${it.resolved ? ` · ${esc(it.resolved)}` : ""}</span></div>${rows || it.questions.map((q) => `<div class="qa"><span class="qt">${esc(q.question)}</span></div>`).join("")}</div>`
  }
  function sendAnswers(rid, agentId) {
    const item = S.view.attention.find((a) => a.requestId === rid)
    const questions = item?.questions || (S.feeds[agentId] || []).find((x) => x.id === rid)?.questions || []
    const answers = {}
    let missing = -1
    questions.forEach((q, qi) => {
      const a = qanswer(q, qdraft(rid, qi))
      if (a) answers[q.question] = a
      else if (missing < 0) missing = qi
    })
    if (missing >= 0) {
      const set = doc.querySelector(`[data-qset="${CSS.escape(`${rid}:${missing}`)}"]`)
      if (set) {
        set.setAttribute("aria-invalid", "true")
        set.querySelector("input")?.focus()
      }
      return toast(`Pick an answer for “${questions[missing].header || questions[missing].question}” first`, "err")
    }
    postAnswer(rid, agentId, { answers: answers }, "Answer sent")
  }
  function postAnswer(rid, agentId, body, ok) {
    S.qsending.add(rid)
    render()
    act("/api/answer", Object.assign({ agentId: agentId, requestId: rid }, body), ok).then((r) => {
      S.qsending.delete(rid)
      if (r) delete S.qd[rid]
      render()
    })
  }
  function onQuestionInput(t) {
    if (t.dataset.qtext !== undefined) {
      const d = qdraft(t.dataset.qtext, Number(t.dataset.qi))
      d.text = t.value
      // typing your own answer picks "Other"
      const box = t.closest(".qopt")?.querySelector("input[data-oi]")
      if (box && t.value.trim() && !box.checked) {
        box.checked = true
        onQuestionInput(box)
      }
      return true
    }
    if (t.dataset.q === undefined) return false
    const rid = t.dataset.q
    const qi = Number(t.dataset.qi)
    const d = qdraft(rid, qi)
    const set = t.closest("fieldset")
    if (set) set.removeAttribute("aria-invalid")
    const item = S.view.attention.find((a) => a.requestId === rid)
    const q = (item?.questions || [])[qi]
    const label = t.dataset.oi === "other" ? null : q ? q.options[Number(t.dataset.oi)]?.label : null
    if (t.type === "radio") {
      d.picked = label ? [label] : []
      d.other = !label
      if (!label) t.closest(".qopt")?.querySelector(".qtext")?.focus()
    } else if (!label) {
      d.other = t.checked
      if (t.checked) t.closest(".qopt")?.querySelector(".qtext")?.focus()
    } else d.picked = t.checked ? d.picked.filter((l) => l !== label).concat([label]) : d.picked.filter((l) => l !== label)
    return true
  }
  doc.addEventListener("change", (e) => {
    const d = e.target?.dataset
    if (d?.loEnd) {
      const st = loState(d.loEnd)
      st.end[e.target.checked ? "add" : "delete"](Number(d.pid))
      return
    }
    if (d?.loRem) {
      const st = loState(d.loRem)
      st.remember[e.target.checked ? "add" : "delete"](d.name)
      return
    }
    if (e.target?.dataset) onQuestionInput(e.target)
  })
  doc.addEventListener("input", (e) => {
    if (e.target?.dataset?.qtext !== undefined) onQuestionInput(e.target)
  })
  doc.addEventListener("keydown", (e) => {
    // Enter in "Other" sends, like a form
    if (e.key === "Enter" && e.target?.dataset?.qtext !== undefined) {
      e.preventDefault()
      const card = e.target.closest("[data-qcard]")
      const btn = card?.querySelector("[data-qsend]")
      if (btn && !btn.disabled) sendAnswers(btn.dataset.qsend, btn.dataset.qagent)
    }
  })

  // ── views ──
  /** An empty view: what belongs here, and the one thing you can do about it. */
  const SKEL_CARD = '<div class="sk"><i class="w1"></i><i class="w2"></i><i class="w4"></i><i class="w3"></i></div>'
  const EMPTY = (ic, title, body, action) => [
    {
      k: "empty",
      h: `<div class="empty"><div class="ei">${icon(ic)}</div><b>${title}</b><p>${body}</p>${action ? `<div class="acts">${action}</div>` : ""}</div>`,
    },
  ]
  const WRITE = (label, cmd) => `<button class="btn" type="button" data-cmd="${esc(cmd || "")}">${icon("send", "sm")} ${label}</button>`
  const KIND = {
    question: "Question",
    approval: "Approval",
    spec: "Spec",
    plan: "Plan",
    failed: "Failed",
    conflict: "Conflict",
    merge: "Merge failed",
    budget: "Budget",
    stalled: "Stalled",
    looping: "Looping",
    scope: "Out of scope",
    learn: "Learn from this",
    leftovers: "Left running",
    ready: "Ready to merge",
  }
  /** Learn offers whose wording you edited here (offer id → text), sent along when you apply. */
  const learnEdits = new Map()
  /** Choices in a "left running" card, kept across re-renders: batchId → { end: Set<pid>, remember: Set<name> }. */
  const LO = {}
  const loState = (id) => (LO[id] = LO[id] || { end: new Set(), remember: new Set() })
  function leftoverCard(a, i, sel) {
    const st = loState(a.batchId)
    const rows = (a.procs || [])
      .map(
        (p) =>
          `<label class="qopt"><input type="checkbox" data-lo-end="${esc(a.batchId)}" data-pid="${p.pid}"${st.end.has(p.pid) ? " checked" : ""}> End <b>${esc(p.label)}</b> <span class="dim num">pid ${p.pid}</span></label>` +
          `<label class="qopt dim"><input type="checkbox" data-lo-rem="${esc(a.batchId)}" data-name="${esc(p.name.toLowerCase())}"${st.remember.has(p.name.toLowerCase()) ? " checked" : ""}> Remember for ${esc(p.name)}</label>`,
      )
      .join("")
    return (
      `<article class="card${sel ? " sel" : ""}" aria-label="Left running: ${esc(a.title)}"><div class="card-k k-leftovers"><span class="led warn"></span>${KIND.leftovers}` +
      `<span class="ago">${a.agent ? `${esc(a.agent)} · ` : ""}${stamp(a.ts)}</span></div><h3>${esc(a.title)}</h3>` +
      `<div class="dim" style="font-size:12.5px">Nothing is ended until you decide.</div>` +
      (a.detail ? `<div class="well">${esc(a.detail)}</div>` : "") +
      `<div class="acts"><button class="btn bad" type="button" data-lo="end" data-i="${i}">End all</button><button class="btn" type="button" data-lo="keep" data-i="${i}">Keep all</button></div>` +
      `<details${st.end.size || st.remember.size ? " open" : ""}><summary>Choose…</summary>${rows}<div class="acts"><button class="btn pri" type="button" data-lo="apply" data-i="${i}">Apply</button></div></details>` +
      "</article>"
    )
  }
  function decideLeftovers(a, how) {
    const st = loState(a.batchId)
    const all = (a.procs || []).map((p) => p.pid)
    const end = how === "end" ? all : how === "keep" ? [] : all.filter((p) => st.end.has(p))
    const remember = how === "apply" ? Array.from(st.remember) : []
    return act("/api/leftovers", { batchId: a.batchId, end: end, remember: remember }, (r) =>
      [
        r.ended.length ? `Ended ${r.ended.length}` : "",
        r.kept.length ? `kept ${r.kept.length}` : "",
        r.failed.length ? `${r.failed.length} could not be ended` : "",
      ]
        .filter(Boolean)
        .join(", "),
    ).then(() => {
      delete LO[a.batchId]
    })
  }
  /** Problems can be put away; approvals and plans can't. A problem that changes comes back. */
  const DISMISSABLE = { failed: 1, stalled: 1, looping: 1, scope: 1, merge: 1, conflict: 1, budget: 1 }
  // what the problem is, not when it was last touched: a conflict's time moves with every event of the agent
  const dkey = (a) => `${a.kind}:${a.agentId || ""}:${a.title}:${(a.detail || "").slice(0, 120)}`
  const inbox = () => (S.view ? S.view.attention.map((a, i) => ({ a, i })).filter((x) => !S.dismissed.has(dkey(x.a))) : [])
  function dismiss(list) {
    list.forEach((a) => {
      S.dismissed.add(dkey(a))
    })
    store.set("dismissed", Array.from(S.dismissed).slice(-500))
    render()
  }
  /** What each kind of inbox item asks of you, said after the agent's name. */
  const ASKS = {
    question: "is asking you",
    approval: "needs your approval",
    plan: "proposes a plan",
    ready: "is ready to merge",
    failed: "failed",
    conflict: "has a conflict",
    merge: "couldn't merge",
    budget: "hit the budget",
    stalled: "looks stalled",
    looping: "seems to be looping",
    scope: "went out of scope",
    learn: "noticed a correction",
    spec: "proposes a spec to build to",
  }
  /** An inbox card's header: who (mark with live status, name), what they want, the kind and when. */
  function cardHead(a, mark) {
    const ag = a.agentId ? agentById(a.agentId) : a.kind === "plan" || a.kind === "spec" ? S.view.lead : null
    const who = ag ? (ag.lead ? "The lead" : ag.name) : a.agent || "Baton"
    return (
      `<div class="ih">${ag ? face(ag, ag.lead) : `<span class="am sys" aria-hidden="true">${mark || icon("alert", "xs")}</span>`}` +
      `<span class="iw"><b>${esc(who)}</b> <span>${esc(ASKS[a.kind] || KIND[a.kind] || a.kind)}</span></span>` +
      `<span class="ik k-${esc(a.kind)}">${a.kind === "question" ? icon("ask", "xs") : mark || ""}${esc(a.toolKind || KIND[a.kind] || a.kind)}</span>${stamp(a.ts)}</div>`
    )
  }
  const RED = {
    red: ["ok", "Red ✓ — the tests fail before any work"],
    passed: ["err", "The tests already PASS — they test nothing new"],
    suspicious: ["warn", "Red, but maybe for the wrong reason"],
    skipped: ["", "Red run skipped"],
  }
  /** Spec-first: SPEC.md rendered, the test files (collapsible, highlighted), the red run, one decision. */
  function specCardHtml(sp, i, sel, item) {
    const r = sp.red ? RED[sp.red.status] || RED.skipped : null
    const red = r
      ? `<div class="spec-red"><span class="led ${r[0]}"></span><b>${esc(r[1])}</b>${sp.red.note && sp.red.status !== "red" ? ` <span class="muted">${esc(sp.red.note)}</span>` : ""}` +
        (sp.red.output ? `<pre class="well">${esc(sp.red.output.split("\n").slice(-12).join("\n"))}</pre>` : "") +
        "</div>"
      : ""
    const ext = (p) => (/\.([a-z0-9]+)$/i.exec(p) || [])[1] || ""
    const tests = sp.tests
      .map((t) => {
        const key = `spec-test:${t.path}`
        const open = isOpen(key)
        const n = t.content.split("\n").length
        return (
          `<div class="spec-test${open ? " open" : ""}"><button class="tools-h" type="button" data-toggle="${esc(key)}" aria-expanded="${open}">${icon("chev", "xs chev")}` +
          `<code>${esc(t.path)}</code><span class="tsum">${n} line${n === 1 ? "" : "s"}</span></button>` +
          (open ? `<pre data-lang="${esc(ext(t.path))}"><code>${lib.highlight(t.content, ext(t.path))}</code></pre>` : "") +
          "</div>"
        )
      })
      .join("")
    return (
      `<article class="card spec${sel ? " sel" : ""}" data-kind="spec" aria-label="Spec proposed">${cardHead(item || { kind: "spec" }, icon("plan", "xs"))}` +
      "<h3>A spec and its acceptance tests</h3>" +
      red +
      `<div class="spec-cmd">Acceptance <code>${esc(sp.command)}</code></div>` +
      `<div class="msg md spec-md">${md(sp.markdown)}</div>` +
      `<div class="spec-tests"><h4>Tests (${sp.tests.length})</h4>${tests}</div>` +
      `<div class="acts"><button class="btn go" type="button" data-a="spec-ok" data-i="${i}">${icon("ok", "sm")} Approve spec + tests</button><span class="spacer"></span>` +
      `<button class="btn bad deny" type="button" data-a="spec-no" data-i="${i}">Request changes…</button></div>` +
      "</article>"
    )
  }
  function inboxView() {
    const items = inbox()
    const hidden = S.view.attention.length - items.length
    const restore = hidden ? `<button class="btn sm ghost" type="button" data-restore>Show ${plural(hidden, "dismissed item")}</button>` : ""
    if (!items.length)
      return EMPTY(
        "inbox",
        "Nothing needs you",
        "Approvals, plans, finished work and problems land here as they happen.",
        restore ||
          (S.view.lead ? WRITE("Give the lead a task") : `<button class="btn" type="button" data-go="agents">${icon("agents", "sm")} See agents</button>`),
      )
    const firstApproval = items.findIndex((x) => x.a.kind === "approval")
    const problems = items.filter((x) => DISMISSABLE[x.a.kind])
    // the header already says how many need you: a row here only when there's something to do with them
    const tools =
      (problems.length > 1 ? `<button class="btn sm ghost" type="button" data-dismiss-all>Dismiss ${plural(problems.length, "problem")}</button>` : "") +
      restore
    // corrections Baton can learn from are a click away; the count is in the header already
    const learned = '<button class="btn sm ghost" type="button" data-learned>Learned from your corrections…</button>'
    const head = [{ k: "h", h: `<div class="h2 tools-row">${tools}${learned}</div>` }]
    return head.concat(
      items.map((x, n) => {
        const a = x.a
        const i = x.i
        let acts = ""
        let keys = ""
        if (a.kind === "question" && a.questions) {
          return {
            k: `a:${a.requestId}`,
            h:
              `<article class="card q${n === 0 ? " sel" : ""}" data-kind="question" aria-label="Question from ${esc(a.agent || "an agent")}">${cardHead(a)}` +
              `${questionCard(a.requestId, a.agentId, a.questions, a.agent)}</article>`,
          }
        }
        if (a.kind === "spec" && S.view.spec && S.view.spec.status === "proposed") return { k: "a:spec", h: specCardHtml(S.view.spec, i, n === 0, a) }
        if (a.kind === "leftovers" && a.batchId) return { k: `lo:${a.batchId}`, h: leftoverCard(a, i, n === 0) }
        if (a.kind === "approval") {
          const always = (a.options || []).filter((o) => o.kind === "allow_always")
          acts =
            `<button class="btn go${always.length ? "" : " wide"}" type="button" data-a="allow" data-i="${i}">${icon("ok", "sm")} Allow${always.length ? " once" : ""}</button>` +
            always.map((o) => `<button class="btn" type="button" data-a="${esc(o.optionId)}" data-i="${i}">Allow always</button>`).join("") +
            '<span class="spacer"></span>' +
            `<button class="btn ghost" type="button" data-a="deny-why" data-i="${i}">Deny, saying why…</button>` +
            `<button class="btn bad deny" type="button" data-a="deny" data-i="${i}">${icon("x", "sm")} Deny</button>`
          if (n === firstApproval) keys = '<div class="keys" aria-hidden="true"><kbd>Y</kbd> allow <kbd>N</kbd> deny</div>'
        } else if (a.kind === "learn" && a.learn) {
          // "Turn this into a rule?": the proposed rule, the correction it came from, where it can go
          const text = learnEdits.get(a.requestId) || a.learn.text
          const src = a.learn.source || {}
          return {
            k: `a:${a.requestId}:${text.length}`,
            h:
              `<article class="card learn${n === 0 ? " sel" : ""}" data-kind="learn" aria-label="Turn this into a rule: ${esc(text)}">${cardHead(a, icon("plan", "xs"))}` +
              `<h3>Turn this into a rule?</h3><div class="well"><b>${esc(text)}</b></div>` +
              `<p class="dim">${esc(src.context || src.kind || "")}: “${esc(src.quote || "")}”${a.learn.by ? ` · reworded by ${esc(a.learn.by)}` : ""}</p>` +
              '<div class="acts">' +
              `<button class="btn${a.learn.target === "note" ? " pri" : ""}" type="button" data-a="learn-note" data-i="${i}">Team note</button>` +
              `<button class="btn${a.learn.target === "skill" ? " pri" : ""}" type="button" data-a="learn-skill" data-i="${i}">${esc(a.learn.skill || "House-style skill")}</button>` +
              (a.learn.rule
                ? `<button class="btn${a.learn.target === "rule" ? " pri" : ""}" type="button" data-a="learn-rule" data-i="${i}">House rule <span class="chip">${esc(a.learn.rule.key)}</span></button>`
                : "") +
              `<button class="btn ghost" type="button" data-a="learn-edit" data-i="${i}">Edit…</button>` +
              '<span class="spacer"></span>' +
              `<button class="btn ghost" type="button" data-a="learn-x" data-i="${i}">Dismiss</button>` +
              "</div></article>",
          }
        } else if (a.kind === "plan")
          acts = `<button class="btn go" type="button" data-a="plan-ok" data-i="${i}">${icon("ok", "sm")} Approve plan</button><span class="spacer"></span><button class="btn bad deny" type="button" data-a="plan-no" data-i="${i}">Reject plan…</button>`
        else if (a.kind === "ready")
          acts = `<button class="btn pri" type="button" data-a="merge" data-i="${i}">${icon("merge", "sm")} Merge changes</button><button class="btn" type="button" data-a="open" data-i="${i}">Review changes</button>`
        else if (a.agentId) acts = `<button class="btn" type="button" data-a="open" data-i="${i}">Open ${esc(a.agent || "agent")}</button>`
        if (DISMISSABLE[a.kind]) acts += `<button class="btn ghost" type="button" data-a="dismiss" data-i="${i}">Dismiss</button>`
        const tasks =
          a.kind === "plan" && S.view.tasks.length
            ? `<div class="well">${S.view.tasks.map((t, k) => `${k + 1}. ${esc(t.title)}${t.owner ? `  → ${esc(t.owner)}` : ""}`).join("\n")}</div>`
            : ""
        // each kind has its own mark, in its colour (the card-k class): what it is before you read it
        const KICON = { approval: "check", plan: "plan", ready: "merge", stalled: "wait", looping: "activity", budget: "bolt" }
        const mark = icon(KICON[a.kind] || "alert", "xs")
        // approvals read "claude-1: Bash(…)": the agent is shown next to the time already
        const title = a.kind === "approval" ? a.title.replace(/^[^:]+:\s*/, "") : a.title
        return {
          k: `a:${a.requestId || (a.kind === "plan" ? "plan" : dkey(a))}`,
          h:
            `<article class="card${n === 0 ? " sel" : ""}" data-kind="${esc(a.kind)}" aria-label="${esc(KIND[a.kind] || a.kind)}: ${esc(title)}">${cardHead(a, mark)}<h3>${esc(title)}</h3>` +
            (a.detail ? `<div class="well">${esc(a.detail)}</div>` : "") +
            tasks +
            (acts ? `<div class="acts">${acts}</div>` : "") +
            keys +
            "</article>",
        }
      }),
    )
  }
  /**
   * What you said that this agent hasn't received yet (the lead's page also shows your @messages to
   * others). Steering: it reads it at its next step. Queued: held until the turn ends, so it can
   * still be edited or cancelled. Once delivered it is an ordinary prompt in the conversation.
   */
  function pendingFor(a) {
    return (S.view.pending || []).filter((p) => p.agentId === a.id || (a.lead && p.to))
  }
  function pendingBubble(p, owner) {
    const queued = p.mode === "queue"
    const many = queued && (S.view.pending || []).filter((x) => x.agentId === p.agentId && x.held).length > 1
    const who = p.from && p.from !== (S.me || "web") ? p.from : "You"
    const to = p.to ? `<span class="to">→ ${esc(p.to)}</span>` : ""
    const label = queued ? `Queued${many ? ` <span class="num">#${p.order}</span>` : ""}` : "Steering"
    const reader = p.to || (owner?.lead ? "the lead" : owner?.name || "the agent")
    const hint = queued ? `Sent when ${esc(reader)} finishes this turn` : `${esc(reader)} reads it at its next step`
    return (
      `<div class="prompt pending" data-mode="${queued ? "queue" : "steer"}">` +
      `<div class="ph"><b>${esc(who)}</b>${to}<span class="pstate">${queued ? icon("wait", "xs") : icon("steer", "xs")}${label}</span></div>` +
      `<div class="pt">${esc(p.text)}</div>` +
      `<div class="pa"><span class="hint">${hint}</span>` +
      (p.held
        ? `<button class="btn sm ghost" type="button" data-edit="${esc(p.id)}">Edit</button><button class="btn sm ghost" type="button" data-cancel="${esc(p.id)}" aria-label="Cancel queued message: ${esc(p.text.slice(0, 60))}">Cancel</button>`
        : "") +
      "</div></div>"
    )
  }
  function feedView(a) {
    const items = S.feeds[a.id] || []
    const pend = pendingFor(a).map((p) => ({ k: `p:${p.id}:${p.mode}:${p.order || 0}:${p.text.length}`, h: `<div class="blk">${pendingBubble(p, a)}</div>` }))
    if (!items.length && pend.length) return pend
    if (!items.length)
      return EMPTY(
        a.lead ? "lead" : "agents",
        a.lead ? "The lead is ready" : `${esc(a.name)} hasn’t done anything yet`,
        a.lead
          ? "Its conversation shows up here: it plans, starts agents and merges their work."
          : "What it reads, runs and changes shows up here as it works.",
        WRITE(a.lead ? "Give the lead a task" : `Message ${esc(a.name)}`),
      )
    const live = a.status === "busy" || a.status === "starting" || a.status === "awaiting_approval"
    const out = conversation(items, a, live)
    // its own to-do list, where you're reading: right above what it's doing now
    if (a.todos?.length) out.push({ k: "todos", h: `<div class="blk">${todoList(a.todos, `todo:${a.id}`)}</div>` })
    // what it's doing right now, at the end of the conversation
    if (live)
      out.push({
        k: "live",
        h:
          `<div class="live">${a.status === "awaiting_approval" ? icon("alert", "sm") : '<span class="spin"></span>'}` +
          `<span>${esc(a.question ? "Waiting for your answer" : a.status === "awaiting_approval" ? "Waiting for your approval" : a.activity || statusText(a))}</span>` +
          (a.turnStartedAt ? since(a.turnStartedAt, "faint num") : "") +
          (a.status === "awaiting_approval" ? '<button class="btn sm" type="button" data-go="inbox">Open inbox</button>' : "") +
          "</div>",
      })
    // not delivered yet: below everything that has happened, right above the composer
    out.push(...pend)
    return out
  }
  /** An agent's to-do list as a checklist: done ticked, the current one marked, the rest open. */
  function todoList(todos, key) {
    const done = todos.filter((t) => t.status === "completed").length
    const open = isOpen(key, true)
    const rows = todos
      .map((t) => {
        const st = t.status === "completed" ? "done" : t.status === "in_progress" ? "now" : ""
        const word = st === "done" ? "done" : st === "now" ? "in progress" : "to do"
        return `<li class="todo ${st}"><span class="tick" aria-hidden="true">${st === "done" ? icon("ok", "xs") : ""}</span><span class="tt">${esc(t.content)}</span><span class="sr">, ${word}</span></li>`
      })
      .join("")
    return (
      `<section class="todos" aria-label="To-do list"><button class="todos-h" type="button" data-toggle="${esc(key)}" aria-expanded="${open}">${icon("chev", "xs chev")}` +
      `<b>To-do</b><span class="num dim">${done}/${todos.length} done</span>${meter(done / todos.length)}</button>` +
      (open ? `<ul class="todo-l">${rows}</ul>` : "") +
      "</section>"
    )
  }
  /** How full an agent's context window is, as a small gauge with the number beside it. */
  function contextGauge(p, bare) {
    const pc = Math.round(p * 100)
    const lvl = pc >= 90 ? " err" : pc >= 75 ? " warn" : ""
    return `<span class="ctx${lvl}" title="Context window ${pc}% full"><span class="gauge" role="meter" aria-label="Context window" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pc}"><i style="width:${pc}%"></i></span>${pc}%${bare ? "" : " context"}</span>`
  }
  const ORDER = { awaiting_approval: 0, error: 1, busy: 2, starting: 3, ready: 4, sleeping: 5, exited: 6 }
  function agentsView() {
    const list = S.view.agents.slice().sort((x, y) => (ORDER[x.status] ?? 9) - (ORDER[y.status] ?? 9) || (y.lastEventAt || 0) - (x.lastEventAt || 0))
    const F = { all: "All", busy: "Working", waiting: "Needs you", idle: "Idle", stopped: "Stopped" }
    const keep = (a) =>
      S.filter === "all" ||
      (S.filter === "busy" && (a.status === "busy" || a.status === "starting")) ||
      (S.filter === "waiting" && (a.status === "awaiting_approval" || a.status === "error")) ||
      (S.filter === "idle" && a.status === "ready") ||
      (S.filter === "stopped" && a.status === "exited")
    const head = {
      k: "f",
      h:
        '<div class="filters" role="group" aria-label="Show agents">' +
        Object.keys(F)
          .map((f) => {
            const n =
              f === "all"
                ? list.length
                : list.filter((a) => {
                    const s = S.filter
                    S.filter = f
                    const r = keep(a)
                    S.filter = s
                    return r
                  }).length
            return `<button class="btn sm${S.filter === f ? "" : " ghost"}" type="button" aria-pressed="${S.filter === f}" data-filter="${f}">${F[f]} <span class="dim num">${n}</span></button>`
          })
          .join("") +
        "</div>",
    }
    if (!list.length)
      return EMPTY(
        "agents",
        "No agents yet",
        "Agents the lead starts, or that you start yourself, show up here with what they’re doing.",
        WRITE("Start agents", "/spawn "),
      )
    const shown = list.filter(keep)
    return [
      head,
      {
        k: `g:${S.filter}`,
        h: `<div class="agrid">${shown.length ? shown.map(agentCard).join("") : `<div class="dim" style="padding:20px 4px">No ${esc(F[S.filter].toLowerCase())} agents right now. <a href="#" data-filter="all">Show all</a></div>`}</div>`,
      },
    ]
  }
  const meter = (p) => {
    const pc = Math.round(Math.max(0, Math.min(1, p || 0)) * 100)
    return `<div class="meter${pc >= 100 ? " done" : ""}" role="progressbar" aria-label="Progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pc}"><i style="width:${pc}%"></i></div>`
  }
  function agentCard(a) {
    const ws = a.workspace
    return (
      '<div class="card click" role="link" tabindex="0" aria-label="Open ' +
      esc(a.name) +
      ", " +
      esc(statusText(a)) +
      '" data-agent="' +
      esc(a.id) +
      '"><div class="ac-top">' +
      face(a) +
      "<b>" +
      esc(a.name) +
      '</b><span class="st"><span class="led ' +
      esc(a.status) +
      '"></span> ' +
      esc(statusText(a)) +
      (a.turnStartedAt && a.status === "busy" ? ` · ${since(a.turnStartedAt)}` : "") +
      '</span></div><div class="ac-meta" title="' +
      esc([a.adapter, a.model, a.role].filter(Boolean).join(" · ") + (a.label ? ` — ${a.label}` : "")) +
      '">' +
      esc([a.adapter, a.model, a.role].filter(Boolean).join(" · ")) +
      (a.label ? ` — ${esc(a.label)}` : "") +
      "</div>" +
      (a.activity || a.detail
        ? `<div class="ac-now" title="${esc(a.status === "busy" ? a.activity || a.detail : a.detail || a.activity)}">${esc(a.status === "busy" ? a.activity || a.detail : a.detail || a.activity)}</div>`
        : "") +
      (a.progress != null ? meter(a.progress) : "") +
      '<div class="ac-stats num">' +
      (a.startedAt && a.status !== "exited" ? `<span title="Running for">${icon("wait", "xs")}${since(a.startedAt)}</span>` : "") +
      `<span title="Cost">${money(a.cost || 0)}</span>` +
      (a.eta && (a.status === "busy" || a.status === "awaiting_approval") ? `<span title="Estimated time left">${etaText(a.eta)} left</span>` : "") +
      "<span>" +
      count(a.toolCalls) +
      " tools</span>" +
      (a.todos?.length ? `<span>${a.todos.filter((t) => t.status === "completed").length}/${a.todos.length} to-dos</span>` : "") +
      (ws?.files.length
        ? `<span><span class="plus">+${ws.added}</span> <span class="minus">−${ws.removed}</span> · ${plural(ws.files.length, "file")}</span>`
        : "") +
      (a.context != null ? contextGauge(a.context) : "") +
      "</div></div>"
    )
  }
  function activityView() {
    const v = S.view
    const out = []
    if (v.tasks.length) {
      const done = v.tasks.filter((t) => t.state === "completed").length
      out.push({
        k: "tasks",
        h:
          '<div class="card"><div class="card-k">' +
          icon("plan", "sm") +
          " Plan" +
          (v.plan
            ? ` <span class="chip ${v.plan.status === "approved" ? "ok" : v.plan.status === "rejected" ? "err" : "warn"}">${esc(v.plan.status)}</span>`
            : "") +
          '<span class="ago num">' +
          done +
          "/" +
          v.tasks.length +
          " done</span></div>" +
          meter(done / v.tasks.length) +
          '<div class="tasks" style="margin-top:10px">' +
          v.tasks.map(taskRow).join("") +
          "</div></div>",
      })
    }
    if (!v.bus.length)
      return out.length
        ? out
        : EMPTY(
            "activity",
            "No messages between agents yet",
            "The plan and what agents tell each other show up here once the lead hands out work.",
            S.view.lead ? WRITE("Give the lead a task") : "",
          )
    out.push({ k: "bh", h: '<div class="h2" style="margin-top:18px"><h2>Between agents · newest first</h2><span class="line"></span></div>' })
    let last = 0
    v.bus
      .slice()
      .reverse()
      .forEach((m) => {
        if (last && last - m.ts > 15 * 60 * 1000)
          out.push({
            k: `s:${m.id}`,
            h: `<div class="sep">${esc(new Date(m.ts).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }))}</div>`,
          })
        last = m.ts
        out.push({ k: `b:${m.id}`, h: `<div>${handoff({ id: m.id, h: m.h, ts: m.ts }, m.to)}</div>` })
      })
    return out
  }
  // the team's PLAN: read-only rendering (GET /api/plan-doc when its version moves); the user may add a note
  let planLoading = 0
  function loadPlanDoc() {
    const want = S.view.planDoc?.version ?? -1
    if (planLoading === want + 1) return
    planLoading = want + 1
    api("/api/plan-doc").then(
      (d) => {
        S.planDoc = d
        planLoading = 0
        if (S.route.name === "plan") render()
      },
      () => {
        planLoading = 0
      },
    )
  }
  function planView() {
    const d = S.planDoc
    if (!d || (S.view.planDoc && d.version !== S.view.planDoc.version)) loadPlanDoc()
    if (!d) return [{ k: "pl", h: '<div class="empty"><div class="ei"><span class="spin"></span></div><b>Loading the PLAN…</b></div>' }]
    const recent = d.edits.slice(-6).reverse()
    const last = recent[0]
    return [
      {
        k: `pd:${d.version}`,
        h:
          '<div class="card plan-doc"><div class="card-k">' +
          icon("plan", "sm") +
          ` PLAN <span class="chip info num">v${d.version}</span>` +
          (last ? `<span class="ago">${esc(last.by)} · <time data-ago="${last.at}">${ago(last.at)}</time></span>` : "") +
          `</div><div class="md">${md(d.text)}</div></div>`,
      },
      {
        k: `pe:${d.version}`,
        h:
          '<div class="h2"><h2>Recent changes</h2><span class="line"></span></div><div class="card"><div class="tasks">' +
          recent
            .map(
              (e) =>
                `<div class="task"><span class="tick2">${icon("edit", "xs")}</span><div class="tb2"><b>${esc(e.by)}</b> ${esc(e.op)} ${esc(e.section === "*" ? "the whole doc" : e.section)}<small>v${e.version} · <time data-ago="${e.at}">${ago(e.at)}</time></small></div></div>`,
            )
            .join("") +
          "</div></div>",
      },
      ...(viewOnly
        ? []
        : [
            {
              k: "pn",
              h: '<div class="card plan-note" data-plan-note><div class="card-k">Add a note to the Log</div><div class="plan-note-row"><input id="planNote" class="qtext" maxlength="1000" placeholder="A note every agent sees in the PLAN…" aria-label="Note for the PLAN"><button class="btn sm pri" type="button" data-plan-send>Add</button></div></div>',
            },
          ]),
    ]
  }
  function sendPlanNote() {
    const el = $("planNote")
    const text = el?.value.trim()
    if (!text) return
    act("/api/plan-doc/note", { text }, "Added to the PLAN").then((r) => {
      if (!r) return
      el.value = ""
      S.planDoc = r.doc
      render()
    })
  }
  function taskRow(t) {
    const cls = t.state === "completed" ? "done" : t.state === "working" ? "running" : t.state === "failed" || t.state === "rejected" ? "failed" : ""
    return `<div class="task ${cls}"><span class="tick2">${cls === "done" ? icon("ok", "xs") : cls === "failed" ? icon("x", "xs") : ""}</span><div class="tb2">${esc(t.title)}${t.owner ? `<small>${esc(t.owner)} · ${esc(t.state)}</small>` : `<small>${esc(t.state)}</small>`}${t.doneWhen ? `<small>done when: ${esc(t.doneWhen.join("; "))}</small>` : ""}${t.boundaries ? `<small>don't touch: ${esc(t.boundaries.join("; "))}</small>` : ""}${t.evidence ? "<small>evidence: screenshots</small>" : ""}</div></div>`
  }
  function changesView() {
    const list = withChanges()
    if (!list.length)
      return EMPTY(
        "changes",
        "No unmerged changes",
        "Work agents do in their own worktrees waits here, file by file, until you merge it.",
        `<button class="btn" type="button" data-go="agents">${icon("agents", "sm")} See agents</button>`,
      )
    const tot = list.reduce((s, a) => [s[0] + a.workspace.added, s[1] + a.workspace.removed, s[2] + a.workspace.files.length], [0, 0, 0])
    return [
      {
        k: "h",
        h: `<div class="h2"><h2>${plural(list.length, "agent")} · ${plural(tot[2], "file")} · <span class="plus">+${tot[0]}</span> <span class="minus">−${tot[1]}</span></h2><span class="line"></span></div>`,
      },
    ].concat(list.map((a) => ({ k: `c:${a.id}`, h: `<div class="card">${workspaceBlock(a, true)}</div>` })))
  }
  /** A path as its folder (dim) and its name. */
  function filePath(p) {
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"))
    return i < 0 ? esc(p) : `<i>${esc(p.slice(0, i + 1))}</i>${esc(p.slice(i + 1))}`
  }
  function workspaceBlock(a, title) {
    const ws = a.workspace
    const merge = ws.merge
    const state = merge
      ? `<span class="chip ${merge.status === "merged" ? "ok" : merge.status === "failed" || merge.status === "conflict" ? "err" : "warn"}">${esc(merge.status)}</span>`
      : ""
    const review = ws.review
      ? `<span class="chip ${ws.review.status === "approve" ? "ok" : ws.review.status === "changes_requested" ? "err" : "info"}">review: ${esc(ws.review.status.replace("_", " "))}</span>`
      : ""
    return (
      (title
        ? `<div class="ac-top">${face(a)}<b>${esc(a.name)}</b><span class="st">${state}${review}</span></div>`
        : `<div class="card-k">${icon("changes", "sm")} ${esc(ws.mode === "worktree" ? "worktree" : "shared")} ${state}${review}</div>`) +
      '<div class="ac-meta">' +
      (ws.branch ? `${icon("branch", "xs")}<span title="${esc(ws.branch)}">${esc(ws.branch)}</span> · ` : "") +
      plural(ws.files.length, "file") +
      ' · <span class="plus">+' +
      ws.added +
      '</span> <span class="minus">−' +
      ws.removed +
      "</span></div>" +
      (ws.files.length
        ? '<div class="files">' +
          ws.files
            .slice(0, 40)
            .map(
              (f) =>
                `<div class="file" title="${esc(f.path)}"><span class="p">${filePath(f.path)}</span><span class="plus num">+${f.added}</span><span class="minus num">−${f.removed}</span></div>`,
            )
            .join("") +
          (ws.files.length > 40 ? `<div class="file dim">${plural(ws.files.length - 40, "more file")}</div>` : "") +
          "</div>"
        : "") +
      (ws.conflicts.length
        ? '<div class="alert err" style="margin-top:10px">' +
          icon("alert", "sm") +
          "<div>Conflicts with " +
          ws.conflicts.map((c) => `<b>${esc(c.with)}</b> (${esc(c.files.slice(0, 3).join(", "))})`).join(", ") +
          "</div></div>"
        : "") +
      (merge?.detail ? `<div class="well">${esc(merge.detail)}</div>` : "") +
      (ws.files.length && ws.mode === "worktree"
        ? '<div class="acts"><button class="btn pri" type="button" data-merge="' +
          esc(a.id) +
          '">' +
          icon("merge", "sm") +
          " Merge changes</button>" +
          `<button class="btn" type="button" data-rvopen="${esc(a.id)}">${icon("edit", "sm")} Review diff${rvCount(a.id)}</button>` +
          (title ? `<button class="btn" type="button" data-agent="${esc(a.id)}">Open ${esc(a.name)}</button>` : "") +
          '<button class="btn ghost" type="button" data-cmd="/review ' +
          esc(a.name) +
          '">Ask for review</button></div>'
        : "")
    )
  }

  // ── diff review: comment on a worker's lines, send them as one message ──
  /** Per agent: its diff, the selected lines, and comments (pending until sent; kept on this device). */
  function rvState(id) {
    if (!S.rv[id]) S.rv[id] = { patch: null, lines: [], hash: "", key: "", loading: false, err: "", sel: null, comments: store.get("review")?.[id] || [] }
    return S.rv[id]
  }
  /** " · 2 comments" on the Review button when there are comments for this agent. */
  function rvCount(id) {
    const n = (S.rv[id] ? S.rv[id].comments : store.get("review")?.[id] || []).length
    return n ? ` · ${n}` : ""
  }
  function rvSave() {
    const all = store.get("review") || {}
    for (const id in S.rv) {
      if (S.rv[id].comments.length) all[id] = S.rv[id].comments
      else delete all[id]
    }
    store.set("review", all)
  }
  function rvLoad(id) {
    const st = rvState(id)
    if (st.loading) return
    st.loading = true
    api(`/api/diff?agentId=${encodeURIComponent(id)}`)
      .then(
        (r) => {
          st.patch = r.patch || ""
          st.truncated = !!r.truncated
          st.lines = lib.reviewDiffLines(st.patch)
          st.hash = lib.reviewHash(st.patch)
          st.err = ""
        },
        (e) => {
          st.err = e.message
        },
      )
      .then(() => {
        st.loading = false
        render()
      })
  }
  const rvAddressed = (st, c) => !!c.sentTo && !!c.base && st.patch != null && c.base !== st.hash && lib.reviewAddressed(c, st.lines)
  function rvThread(id, st, c) {
    const state = c.sentTo
      ? `<span class="rv-to">Sent → ${esc(c.sentTo)}</span>${rvAddressed(st, c) ? '<span class="chip ok">addressed?</span>' : ""}`
      : '<span class="dim">Pending</span>'
    return (
      `<div class="rv-c${c.sentTo ? " sent" : ""}">` +
      (c.lines.length > 1 ? `<div class="rv-at">${esc(lib.reviewLocation(c))}</div>` : "") +
      `<div class="rv-t">${esc(c.text)}</div><div class="rv-s">${state}<button class="btn sm ghost" type="button" data-rvr="${esc(c.id)}" data-rvid="${esc(id)}">${c.sentTo ? "Resolve" : "Remove"}</button></div></div>`
    )
  }
  function diffView(id) {
    const a = agentById(id)
    if (!a)
      return EMPTY(
        "changes",
        "No such agent",
        "It may have finished and been cleaned up.",
        `<button class="btn" type="button" data-go="changes">${icon("changes", "sm")} Changes</button>`,
      )
    const st = rvState(id)
    const ws = a.workspace || { files: [], added: 0, removed: 0 }
    // reload when the worker's worktree changes or its turn ends
    const key = `${a.status}|${ws.added}/${ws.removed}/${(ws.files || []).map((f) => `${f.path}:${f.added}:${f.removed}`).join(",")}`
    if (st.key !== key && !st.loading) {
      st.key = key
      rvLoad(id)
    }
    const pending = st.comments.filter((c) => !c.sentTo).length
    const sent = st.comments.length - pending
    const out = [
      {
        k: "rv-h",
        h:
          `<div class="rv-bar"><button class="btn sm ghost" type="button" data-go="changes" aria-label="Back to changes">${icon("changes", "xs")} Changes</button>` +
          `<b>${esc(a.name)}</b><span class="dim num">${[pending ? plural(pending, "pending comment") : "", sent ? `${sent} sent` : ""].filter(Boolean).join(" · ")}</span>` +
          `<button class="btn sm pri" type="button" data-rvsend="${esc(id)}"${pending ? "" : " disabled"}>Send to ${esc(a.name)}</button></div>`,
      },
    ]
    // a share link watches the run but can't read file contents: say so instead of an error
    if (st.patch == null && st.err && watching())
      return out.concat(
        EMPTY(
          "changes",
          "Diffs aren't part of this link",
          `A read-only link shows what ${esc(a.name)} is doing, not its files. Whoever shared it can review the diff.`,
          `<button class="btn" type="button" data-go="changes">${icon("changes", "sm")} Back to changes</button>`,
        ),
      )
    if (st.err) out.push({ k: "rv-e", h: `<div class="alert err">${icon("alert", "sm")}<div>${esc(st.err)}</div></div>` })
    // still loading (an error leaves the alert above instead of a skeleton that never resolves)
    if (st.patch == null && st.err) return out
    if (st.patch == null)
      return out.concat([
        {
          k: "rv-l",
          h: '<div class="card rv-file" aria-busy="true"><div class="diff-h"><span class="path">Loading the diff…</span></div><div class="skel lines" style="padding:12px 14px"><i class="w3"></i><i class="w4"></i><i class="w2"></i><i class="w5"></i><i class="w4"></i><i class="w1"></i></div></div>',
        },
      ])
    if (!st.lines.length && !st.comments.length) return out.concat([{ k: "rv-0", h: `<div class="dim">${esc(a.name)} has no unmerged changes.</div>` }])
    if (st.truncated) out.push({ k: "rv-tr", h: '<div class="dim">The diff is long: showing its first part.</div>' })
    const placed = new Set()
    const sel = st.sel
    const files = []
    st.lines.forEach((l, i) => {
      if (!files.length || files[files.length - 1].path !== l.path) files.push({ path: l.path, rows: [] })
      files[files.length - 1].rows.push(i)
    })
    for (const f of files) {
      const added = f.rows.filter((i) => st.lines[i].kind === "add").length
      const removed = f.rows.filter((i) => st.lines[i].kind === "del").length
      let h = `<div class="card rv-file"><div class="diff-h">${icon("edit", "xs")}<span class="path">${esc(f.path)}</span><span class="plus num">+${added}</span><span class="minus num">−${removed}</span></div><div class="rv-lines">`
      for (const i of f.rows) {
        const l = st.lines[i]
        const on = sel && i >= sel.a && i <= sel.b
        const cls = l.kind === "add" ? "a" : l.kind === "del" ? "d" : "c"
        h += `<div class="rv-l ${cls}${on ? " sel" : ""}" data-rl="${i}" data-rvid="${esc(id)}" role="button" tabindex="0" aria-pressed="${on ? "true" : "false"}"><span class="n num">${l.n}</span><span class="s">${cls === "a" ? "+" : cls === "d" ? "−" : ""}</span><span class="t">${esc(l.text) || " "}</span></div>`
        for (const c of st.comments) {
          const q = c.lines[c.lines.length - 1]
          if (placed.has(c.id) || c.path !== l.path || !q || q.kind !== l.kind || q.n !== l.n || q.text !== l.text) continue
          placed.add(c.id)
          h += rvThread(id, st, c)
        }
        if (sel && i === sel.b) {
          const loc = lib.reviewLocation({ path: l.path, lines: st.lines.slice(sel.a, sel.b + 1) })
          h += `<div class="rv-act"><button class="btn sm pri" type="button" data-rvc="${esc(id)}">${icon("edit", "xs")} Comment on ${esc(loc.split("/").pop())}</button><button class="btn sm ghost" type="button" data-rvx="${esc(id)}">Clear</button><span class="dim">tap another line for a range</span></div>`
        }
      }
      out.push({ k: `rv-f:${f.path}`, h: `${h}</div></div>` })
    }
    const loose = st.comments.filter((c) => !placed.has(c.id))
    if (loose.length)
      out.push({
        k: "rv-loose",
        h: `<div class="card rv-file"><div class="diff-h"><span class="path">Earlier comments (their lines changed)</span></div>${loose.map((c) => `<div class="rv-at">${esc(lib.reviewLocation(c))}</div>${rvThread(id, st, c)}`).join("")}</div>`,
      })
    return out
  }
  function rvComment(id) {
    const st = rvState(id)
    const sel = st.sel
    if (!sel) return
    const lines = st.lines.slice(sel.a, sel.b + 1).map((l) => ({ kind: l.kind, n: l.n, text: l.text }))
    const path = st.lines[sel.a].path
    const loc = lib.reviewLocation({ path, lines })
    dialog({
      title: `Comment on ${esc(loc)}`,
      body: `<pre class="rv-q">${esc(lines.map((l) => (l.kind === "add" ? "+ " : l.kind === "del" ? "− " : "  ") + l.text).join("\n"))}</pre>`,
      input: "",
      placeholder: "What should change here?",
      ok: "Add comment",
      done: (text) => {
        if (!text) return
        st.comments.push({ id: `rc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, path, lines, text })
        st.sel = null
        rvSave()
        render()
      },
    })
  }
  function rvSend(id) {
    const st = rvState(id)
    const a = agentById(id)
    const pending = st.comments.filter((c) => !c.sentTo)
    if (!a || !pending.length) return
    dialog({
      title: `Send ${plural(pending.length, "comment")} to ${esc(a.name)}`,
      body: "They go as one message: into its current turn if it’s working, otherwise as its next task.",
      label: "Overall note (optional)",
      input: "",
      placeholder: "e.g. then run the tests",
      ok: `Send to ${a.name}`,
      done: (note) => {
        const text = `@${a.name}\n${lib.formatReviewBlock(pending, note)}`
        act("/api/submit", { text, delivery: "steer" }, `Sent ${plural(pending.length, "comment")} to ${a.name}`).then((r) => {
          if (!r) return
          const ids = new Set(pending.map((c) => c.id))
          const at = Date.now()
          for (const c of st.comments)
            if (ids.has(c.id)) {
              c.sentTo = a.name
              c.sentAt = at
              c.base = st.hash
            }
          rvSave()
          render()
        })
      },
    })
  }
  function rvTap(el) {
    const id = el.dataset.rvid
    const st = rvState(id)
    st.sel = lib.reviewSelect(st.lines, st.sel, Number(el.dataset.rl))
    render()
  }
  doc.addEventListener("click", (e) => {
    const el = e.target.closest("[data-rl]")
    if (el) rvTap(el)
  })
  doc.addEventListener("keydown", (e) => {
    const el = e.target?.closest?.("[data-rl]")
    if (el && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault()
      rvTap(el)
    }
  })

  // ── inspector: a summary of the run, or of the agent you're reading ──
  /** One section of the inspector: a small heading, then its body. */
  const sect = (title, body, cls) => `<section class="insp-s${cls ? ` ${cls}` : ""}"><h4>${title}</h4>${body}</section>`
  /** An agent as one row: mark, name, what it's doing; its context window on the right. */
  function agentRow(x) {
    const line = x.question
      ? "waiting for your answer"
      : x.status === "busy"
        ? x.activity || "working"
        : x.status === "awaiting_approval"
          ? "needs your approval"
          : statusText(x)
    return (
      `<button type="button" class="arow" data-agent="${esc(x.id)}">${face(x, x.lead)}<span class="ar-t"><b>${esc(x.lead ? "Lead" : x.name)}</b><small>${esc(line)}</small></span>` +
      (x.context != null ? contextGauge(x.context, true) : `<span class="num faint">${money(x.cost || 0)}</span>`) +
      "</button>"
    )
  }
  function inspector() {
    const r = S.route
    const a = r.name === "agent" ? agentById(r.id) : r.name === "lead" ? S.view.lead : null
    if (a) return agentDetails(a)
    const v = S.view
    const all = agentsAll()
    const by = (f) => all.filter(f).length
    const states = [
      [by((x) => x.status === "busy" || x.status === "starting"), "working"],
      [by((x) => x.question || x.status === "awaiting_approval"), "waiting for you"],
      [by((x) => x.status === "ready" || x.status === "sleeping"), "idle"],
      [by((x) => x.status === "error"), "failed"],
    ].filter((x) => x[0])
    const done = v.tasks.filter((t) => t.state === "completed").length
    const plan = v.tasks.length
      ? `<div class="big"><b class="num">${done}<small>/${v.tasks.length}</small></b><span>tasks done${v.plan ? ` · plan ${esc(v.plan.status)}` : ""}</span></div>${meter(done / v.tasks.length)}`
      : ""
    const tw = withChanges()
    return (
      sect(
        "This run",
        plan +
          `<p class="states">${states.map((x) => `<span><b class="num">${x[0]}</b> ${x[1]}</span>`).join("") || "No agents yet"}</p>` +
          (v.tasks.length ? `<div class="tasks">${v.tasks.map(taskRow).join("")}</div>` : ""),
      ) +
      sect("Cost so far", spendBlock(v.totals, v.forecast), "spend-s") +
      (all.length ? sect(`Agents <span class="num faint">${all.length}</span>`, `<div class="arows">${all.map(agentRow).join("")}</div>`) : "") +
      (tw.length
        ? sect(
            "To merge",
            tw
              .map(
                (x) =>
                  `<button type="button" class="arow" data-agent="${esc(x.id)}">${face(x)}<span class="ar-t"><b>${esc(x.name)}</b><small class="num">${plural(x.workspace.files.length, "file")}</small></span><span class="num"><span class="plus">+${x.workspace.added}</span> <span class="minus">−${x.workspace.removed}</span></span></button>`,
              )
              .join(""),
          )
        : "") +
      memorySection()
    )
  }
  /** Memory: machine free / total, Baton's total, RAM per agent with its biggest processes; Sleep for idle workers. */
  function memorySection() {
    const m = S.mem
    if (!m) return ""
    const tone = m.pressure === "critical" ? "minus" : m.pressure === "low" ? "warn" : ""
    return (
      '<div class="insp-s mem"><h4>' +
      icon("activity", "xs") +
      ' Memory</h4><dl class="kv num"><dt>Free</dt><dd class="' +
      tone +
      '">' +
      mb(m.free) +
      " of " +
      mb(m.total) +
      "</dd><dt>Baton</dt><dd>" +
      mb(m.baton) +
      "</dd></dl>" +
      (m.pressure !== "ok"
        ? `<div class="dim" style="font-size:12px;margin-top:8px">${m.pressure === "critical" ? "Below resources.min_free_gib: new agents wait." : "Running low: sleep idle agents or stop some."}</div>`
        : "") +
      m.agents
        .map(
          (a) =>
            '<div class="mem-a"><div class="mem-h"><span class="led ' +
            esc(a.status) +
            '"></span><b>' +
            esc(a.name) +
            '</b><span class="mem-sp" aria-hidden="true">' +
            esc(spark(a.history)) +
            '</span><span class="num">' +
            (a.rss ? mb(a.rss) : "—") +
            "</span>" +
            (a.sleepable ? `<button class="btn sm ghost" type="button" data-sleep="${esc(a.id)}">Sleep</button>` : "") +
            "</div>" +
            (a.top.length ? `<small class="dim num">${a.top.map((p) => `${esc(p.name)} ${mb(p.rss)}`).join(" · ")}</small>` : "") +
            "</div>",
        )
        .join("") +
      (m.leftovers?.length
        ? '<div class="mem-a"><div class="mem-h"><b>Left running by agents</b></div>' +
          m.leftovers
            .map(
              (l) =>
                `<div class="mem-h"><small class="num">${esc(l.label)} <span class="dim">from ${esc(l.agent)}${l.pending ? " · in the inbox" : ""}</span></small>` +
                `<button class="btn sm ghost" type="button" data-loend="${l.pid}">End</button></div>`,
            )
            .join("") +
          "</div>"
        : "") +
      "</div>"
    )
  }
  function pollMemory() {
    const r = S.route
    if (doc.visibilityState !== "visible" || r.name === "agent" || r.name === "lead" || !S.view) return
    const insp = $("insp")
    if (!insp || insp.offsetParent === null) return
    api("/api/memory").then(
      (m) => {
        S.mem = m
        setHTML($("insp"), inspector())
      },
      () => {},
    )
  }
  setInterval(pollMemory, 10_000)
  setTimeout(pollMemory, 1500)
  /** The agent you're reading: what it's doing, how far along, what it costs and what it touched. */
  function agentDetails(a) {
    const row = (k, v) => (v == null || v === "" ? "" : `<dt>${k}</dt><dd title="${esc(v)}">${esc(v)}</dd>`)
    const live = a.status === "busy" || a.status === "starting"
    const ws = a.workspace
    const ctx =
      a.context != null
        ? (() => {
            const pc = Math.round(a.context * 100)
            return `<div class="ctxbar${pc >= 90 ? " err" : pc >= 75 ? " warn" : ""}"><div class="cb-h"><span>Context window</span><b class="num">${pc}%</b></div><div class="meter" role="meter" aria-label="Context window" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pc}"><i style="width:${pc}%"></i></div></div>`
          })()
        : ""
    return (
      `<section class="insp-s who-s"><div class="ah">${face(a, a.lead, "lg")}<div><b>${esc(a.lead ? "Lead" : a.name)}</b><small>${esc([a.adapter, a.model].filter(Boolean).join(" · "))}</small></div></div>` +
      `<p class="now${live ? " live" : ""}">${live ? '<span class="spin"></span>' : `<span class="led ${esc(a.question ? "q" : a.status)}"></span>`}<span>${esc(a.question ? "Waiting for your answer" : live ? a.activity || "Working" : statusText(a))}</span>${a.turnStartedAt && live ? since(a.turnStartedAt, "faint num") : ""}</p>` +
      (a.detail ? `<p class="dim det">${esc(a.detail)}</p>` : "") +
      (a.progress != null ? meter(a.progress) : "") +
      `<div class="stat3"><div><b class="num">${money(a.cost || 0)}</b><span>cost</span></div><div><b class="num">${a.tokens ? count(a.tokens) : "—"}</b><span>tokens</span></div><div><b class="num">${count(a.toolCalls)}</b><span>tool calls</span></div></div>` +
      ctx +
      '<div class="acts">' +
      (a.status === "busy" || a.status === "awaiting_approval"
        ? `<button class="btn sm" type="button" data-int="${esc(a.id)}">${icon("stop", "xs")} Interrupt ${a.lead ? "lead" : esc(a.name)}</button>`
        : "") +
      (a.lead || a.status === "exited" ? "" : `<button class="btn sm ghost bad" type="button" data-kill="${esc(a.id)}">Stop ${esc(a.name)}</button>`) +
      "</div></section>" +
      (a.todos?.length ? `<section class="insp-s">${todoList(a.todos, `todo-i:${a.id}`)}</section>` : "") +
      (ws && (ws.files.length || ws.mode === "worktree") ? sect(`${icon("changes", "xs")} Files touched`, workspaceBlock(a, false)) : "") +
      sect(
        "Details",
        '<dl class="kv num">' +
          row("Role", a.role) +
          row("Task", a.label && a.label !== a.name && a.label !== "orchestrator" ? a.label : "") +
          row("Approval", a.approval) +
          row("Access", a.access) +
          (a.startedAt && a.status !== "exited" ? `<dt>Running for</dt><dd>${since(a.startedAt)}</dd>` : "") +
          "</dl>",
      )
    )
  }

  // ── chrome: sidebar, bar, tabs ──
  const LEVELS = [
    ["normal", "Normal", "Agents ask for anything risky"],
    ["auto", "Auto", "Agents edit and run commands without asking"],
    ["yolo", "YOLO", "Nothing is asked, nothing is sandboxed"],
    ["ask", "Ask", "Agents ask before every action"],
  ]
  function sidebar() {
    const v = S.view
    const r = S.route.name
    const others = (v.viewers || []).filter((n) => n !== S.me)
    const connWord = S.conn === "live" ? "Live" : S.conn === "offline" ? "Reconnecting…" : "Connecting…"
    // the light says it at a glance; the word says it for everyone (and it's spelled out when not live)
    setHTML(
      $("conn"),
      `<span class="led ${S.conn === "live" ? "ok" : S.conn === "offline" ? "err" : "warn"}"></span><span${S.conn === "live" ? ' class="sr"' : ""}>${connWord}</span>`,
    )
    $("conn").title = S.conn === "live" ? "Connected to Baton" : connWord
    setHTML(
      $("proj"),
      `<div class="pn">${esc(v.project || "project")}</div>${v.title ? `<div class="pt" title="${esc(v.title)}">${esc(v.title)}</div>` : ""}<div class="pb">${icon("branch", "xs")}<span>${esc(v.branch || "no branch")}</span></div>`,
    )
    setHTML(
      $("auto"),
      LEVELS.map(
        (l) =>
          `<button type="button" role="radio" aria-checked="${v.autonomy === l[0]}" data-mode="${l[0]}" title="${esc(l[2])}" class="${v.autonomy === l[0] ? `on ${l[0]}` : ""}">${l[1]}</button>`,
      ).join(""),
    )
    // one thumb slides to the level (a pseudo-element of the track, so it survives the redraw)
    $("auto").style.setProperty(
      "--auto-i",
      String(
        Math.max(
          0,
          LEVELS.findIndex((l) => l[0] === v.autonomy),
        ),
      ),
    )
    $("auto").setAttribute("data-level", v.autonomy || "normal")
    const n = needs()
    const lead = v.lead
    const nav = [
      ["inbox", "inbox", "Inbox", n ? `<span class="count hot num">${n}</span>` : `<span class="count num">${inbox().length || ""}</span>`],
      ["lead", "lead", "Lead", lead ? `<span class="count">${esc(statusText(lead))}<span class="led ${esc(lead.status)}"></span></span>` : ""],
      ["agents", "agents", "Agents", `<span class="count num">${v.agents.length || ""}</span>`],
      ["activity", "activity", "Activity", ""],
      ["plan", "plan", "Plan", v.planDoc ? `<span class="count num">v${v.planDoc.version}</span>` : ""],
      ["changes", "changes", "Changes", withChanges().length ? `<span class="count num">${withChanges().length}</span>` : ""],
    ]
    setHTML(
      $("nav"),
      nav
        .map(
          (x) =>
            `<button type="button" data-go="${x[0]}" class="${r === x[0] ? "on" : ""}"${r === x[0] ? ' aria-current="page"' : ""}>${icon(x[1])}<span>${x[2]}</span>${x[3]}</button>`,
        )
        .join(""),
    )
    // the highlight slides to the current view; on an agent's or a diff's page it rests on Agents / Changes
    const navAt = nav.findIndex((x) => x[0] === (r === "agent" ? "agents" : r === "diff" ? "changes" : r))
    $("nav").style.setProperty("--nav-i", String(Math.max(0, navAt)))
    $("nav").toggleAttribute("data-none", navAt < 0 || r === "agent")
    const list = v.agents.slice().sort((x, y) => (ORDER[x.status] ?? 9) - (ORDER[y.status] ?? 9) || x.name.localeCompare(y.name))
    setHTML(
      $("agentsNav"),
      list.length
        ? list
            .map((a) => {
              const live = a.status === "busy" || a.status === "starting"
              const line = live
                ? a.activity || a.detail || "working"
                : a.question
                  ? "waiting for your answer"
                  : a.status === "awaiting_approval"
                    ? "needs your approval"
                    : a.detail || statusText(a)
              const on = S.route.name === "agent" && S.route.id === a.id
              return (
                `<button type="button" class="agent-link${live ? " live" : ""}${a.question || a.status === "awaiting_approval" ? " wants" : ""}${on ? " on" : ""}"${on ? ' aria-current="page"' : ""} title="${esc(`${a.name} · ${statusText(a)} — ${line}`)}" data-agent="${esc(a.id)}">` +
                face(a) +
                `<span class="al"><span class="an"><b>${esc(a.name)}</b><small>${esc(a.model || a.adapter)}</small>${a.turnStartedAt && live ? since(a.turnStartedAt, "tick num") : ""}</span>` +
                `<span class="ad">${esc(line)}</span>` +
                (a.progress != null && live
                  ? `<span class="ap" aria-hidden="true"><i style="width:${Math.round(Math.max(0, Math.min(1, a.progress)) * 100)}%"></i></span>`
                  : "") +
                "</span></button>"
              )
            })
            .join("")
        : '<div class="faint" style="padding:6px 12px;font-size:12.5px">No agents yet</div>',
    )
    const t = v.totals
    const f = v.forecast
    setHTML(
      $("foot"),
      `<button class="vswitch" type="button" role="switch" aria-checked="${S.verbose}" data-verbose><span class="track" aria-hidden="true"><i></i></span><span>Show thoughts and full tool output</span></button>` +
        spendBlock(t, f) +
        '<div class="viewers">' +
        '<span class="avatar" title="you">' +
        esc((S.me || "w")[0].toUpperCase()) +
        "</span>" +
        others
          .slice(0, 4)
          .map((o) => `<span class="avatar" title="${esc(o)}">${esc(o[0].toUpperCase())}</span>`)
          .join("") +
        "<span>" +
        esc(lib.watchersText(v.watchers || others.map((n) => ({ name: n })), S.me, 2)) +
        '</span><button class="btn sm ghost icon mob-only" style="margin-left:auto" data-palette type="button" title="Commands (Ctrl+K)" aria-label="Open command menu">' +
        icon("cmd", "xs") +
        "</button></div>",
    )
  }
  /** What the run has cost: the figure first, then its pace and where it's heading; the rest in a row. */
  function spendBlock(t, f) {
    const pace = [
      f?.spendPerHour > 0 ? `${money(f.spendPerHour)}/h` : "",
      f?.projectedUsd > t.costUsd ? `~${money(f.projectedUsd)}${f.budgetUsd ? ` of ${money(f.budgetUsd)}` : ""} by the end` : "",
    ].filter(Boolean)
    const budget = f?.budgetUsd ? Math.min(1, t.costUsd / f.budgetUsd) : null
    return (
      `<div class="spend"><div class="sp-h"><span>Spent</span><b class="num">${money(t.costUsd)}</b></div>` +
      (pace.length ? `<div class="sp-s num${f?.budgetProjected > 1 ? " over" : ""}">${esc(pace.join(" · "))}</div>` : "") +
      (budget != null
        ? `<div class="meter${budget >= 1 ? " over" : ""}" role="meter" aria-label="Budget used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(budget * 100)}"><i style="width:${Math.round(budget * 100)}%"></i></div>`
        : "") +
      `<div class="stat3"><div><b class="num">${count(t.input + t.output)}</b><span>tokens</span></div><div><b class="num">${count(t.toolCalls)}</b><span>tool calls</span></div>` +
      `<div><b class="num"><span class="plus">+${count(t.added)}</span> <span class="minus">−${count(t.removed)}</span></b><span>lines</span></div></div></div>`
    )
  }
  /**
   * The run header (wide screens): which run this is, its branch, what the lead is doing, and the
   * autonomy control, above every view. The autonomy switch is one element that moves between here
   * and the phone's run sheet, so its sliding thumb keeps working in both.
   */
  function runhead() {
    const v = S.view
    const lead = v.lead
    const leadLine = lead
      ? `<button type="button" class="rh-lead${lead.status === "busy" || lead.status === "starting" ? " live" : ""}" data-go="lead" title="Open the lead's conversation">${face(lead, true)}<span><b>Lead</b> ${esc(lead.question ? "waiting for your answer" : lead.status === "busy" ? lead.activity || "working" : statusText(lead))}</span>${lead.turnStartedAt && lead.status === "busy" ? since(lead.turnStartedAt, "faint num") : ""}</button>`
      : ""
    setHTML(
      $("rhrun"),
      `<span class="rh-p"><b>${esc(v.project || "project")}</b>${v.title ? `<span class="rh-t" title="${esc(v.title)}">${esc(v.title)}</span>` : ""}<span class="rh-b">${icon("branch", "xs")}${esc(v.branch || "no branch")}</span></span>${leadLine}`,
    )
  }
  /** What the View menu in the run header holds: how much of each conversation to show. */
  function viewMenu() {
    const sw = (on, attr, label, hint) =>
      `<button class="vswitch" type="button" role="menuitemcheckbox" aria-checked="${on}" ${attr}><span class="track" aria-hidden="true"><i></i></span><span><b>${label}</b><small>${hint}</small></span></button>`
    setHTML(
      $("vmenu"),
      sw(S.verbose, "data-verbose", "Thoughts and full tool output", "every thought open, every tool call expanded") +
        sw(S.coord, "data-coordsw", "Coordination calls", "messages, waits and merges between agents") +
        sw(true, "data-foldall", "Fold chat to one line", "open any message to read it in full"),
    )
    $("vmenu").hidden = !S.viewMenu
    doc.querySelector("[data-viewmenu]")?.setAttribute("aria-expanded", String(!!S.viewMenu))
  }
  /** The autonomy switch lives in the run header on wide screens, in the run sheet on phones. */
  function placeAuto() {
    const want = phone() ? $("autoSlot") : $("rhctl")
    if ($("auto").parentElement !== want) want.prepend($("auto"))
  }
  window.matchMedia("(max-width: 820px)").addEventListener("change", () => {
    placeAuto()
    if (S.view) render()
  })
  function bar() {
    const r = S.route
    const v = S.view
    const back = (to) => `<button class="btn ghost icon back" data-go="${to}" type="button" aria-label="Back to ${to}">${icon("back")}</button>`
    // on a phone the switch lives in the menu: say so up here when it isn't the default
    const mode =
      v.autonomy && v.autonomy !== "normal"
        ? `<button class="chip ${v.autonomy === "yolo" ? "yolo" : v.autonomy === "auto" ? "warn" : "info"} mob-only" data-menu type="button" title="Autonomy: ${esc(v.autonomy)}">${esc(LEVELS.find((l) => l[0] === v.autonomy)?.[1] || v.autonomy)}</button>`
        : ""
    const a = r.name === "agent" ? agentById(r.id) : r.name === "lead" ? v.lead : null
    if (a) {
      const acts =
        (a.status === "busy" || a.status === "awaiting_approval"
          ? `<button class="btn sm" data-int="${esc(a.id)}" type="button" aria-label="Interrupt ${a.lead ? "lead" : esc(a.name)}">${icon("stop", "xs")} Interrupt</button>`
          : "") +
        (a.workspace?.files.length && a.workspace.mode === "worktree"
          ? `<button class="btn sm pri" data-merge="${esc(a.id)}" type="button" aria-label="Merge ${esc(a.name)}’s changes">${icon("merge", "xs")} Merge</button>`
          : "") +
        mode +
        '<button class="btn sm ghost icon details-btn" data-details type="button" aria-pressed="' +
        S.details +
        '" aria-label="' +
        (S.details ? "Show conversation" : "Show details") +
        '" title="' +
        (S.details ? "Show conversation" : "Show details") +
        '">' +
        icon(S.details ? "msg" : "info", "sm") +
        "</button>"
      return (
        (r.name === "agent" ? back("agents") : "") +
        face(a, a.lead, "lg") +
        '<div class="titles"><h1><span title="' +
        esc(a.lead ? "Lead" : a.name) +
        '">' +
        esc(a.lead ? "Lead" : a.name) +
        "</span>" +
        // what the conversation is about: the run's title, in the run header (wide) and here on phones
        (a.lead && v.title ? `<span class="htitle mob-only"> · ${esc(v.title)}</span>` : "") +
        '</h1><span class="sub">' +
        esc(a.question ? "waiting for your answer" : a.status === "busy" ? a.activity || statusText(a) : statusText(a)) +
        (a.turnStartedAt && a.status === "busy" ? ` · ${since(a.turnStartedAt)}` : "") +
        '<span class="desk-only"> · ' +
        esc([a.adapter, a.model].filter(Boolean).join(" · ")) +
        '</span></span></div><div class="acts">' +
        lib.readOnlyBadge(v.access, Date.now() + S.skew) +
        acts +
        "</div>"
      )
    }
    const T = {
      inbox: ["Inbox", needs() ? `${plural(needs(), "thing")} need${needs() === 1 ? "s" : ""} you` : inbox().length ? "Nothing urgent" : "All clear"],
      agents: ["Agents", plural(v.agents.length, "agent")],
      activity: ["Activity", "The plan and what agents tell each other"],
      plan: [
        "Plan",
        v.planDoc ? `The team's living plan · v${v.planDoc.version}${v.planDoc.by ? ` · last change by ${v.planDoc.by}` : ""}` : "The team's living plan",
      ],
      changes: ["Changes", "Work waiting in worktrees"],
      diff: ["Review", watching() ? "Their unmerged changes" : "Tap a line to comment on it"],
    }
    const t = T[r.name] || ["", ""]
    return `${r.name === "diff" ? back("changes") : ""}<div class="titles"><h1><span>${t[0]}</span></h1><span class="sub">${esc(t[1])}</span></div><div class="acts">${lib.readOnlyBadge(v.access, Date.now() + S.skew)}${mode}</div>`
  }
  /**
   * The phone's tab bar: Inbox, Lead, Agents, Changes, and Run (the sheet with autonomy, Activity,
   * every agent and the run's numbers). Built once and updated in place, so the sliding capsule
   * and the badges keep their elements (and can move instead of reappearing).
   */
  const TABS = [
    ["inbox", "inbox", "Inbox"],
    ["lead", "lead", "Lead"],
    ["agents", "agents", "Agents"],
    ["changes", "changes", "Changes"],
    ["run", "run", "Run"],
  ]
  function tabbar() {
    const bar = $("tabbar")
    if (!bar.firstElementChild)
      bar.innerHTML = TABS.map(
        (x) =>
          `<button type="button" ${x[0] === "run" ? 'data-menu aria-haspopup="dialog"' : `data-go="${x[0]}"`} data-tab="${x[0]}">${icon(x[1])}<span>${x[2]}</span>` +
          (x[0] === "inbox" || x[0] === "changes" ? `<span class="dot num${x[0] === "changes" ? " quiet" : ""}" data-n="0" aria-hidden="true"></span>` : "") +
          "</button>",
      ).join("")
    const cur = lib.tabFor(S.route.name, S.menu)
    const counts = { inbox: needs(), changes: withChanges().length }
    let at = -1
    TABS.forEach((x, i) => {
      const b = bar.querySelector(`[data-tab="${x[0]}"]`)
      const on = x[0] === cur
      if (on) at = i
      b.classList.toggle("on", on)
      if (x[0] === "run") b.setAttribute("aria-expanded", String(S.menu))
      if (on && x[0] !== "run") b.setAttribute("aria-current", "page")
      else b.removeAttribute("aria-current")
      const n = counts[x[0]]
      const label = n ? `${x[2]}, ${n} ${x[0] === "inbox" ? "waiting" : "to merge"}` : x[0] === "run" ? "Run: autonomy, activity, all agents" : x[2]
      b.setAttribute("aria-label", label)
      const dot = b.querySelector(".dot")
      if (dot) {
        const was = Number(dot.getAttribute("data-n"))
        if (was !== n) {
          dot.textContent = n ? String(n) : ""
          dot.setAttribute("data-n", String(n))
          if (n > was) bump(dot)
        }
      }
    })
    bar.style.setProperty("--tab-i", String(Math.max(0, at)))
    bar.toggleAttribute("data-none", at < 0)
  }
  /**
   * The run sheet (phones): the sidebar slides up over a dimmed page. Opening moves focus into it
   * and closing hands focus back to the Run tab; tapping the dimmed page or dragging the sheet
   * down closes it. On wider screens the sidebar is always there and this only keeps the class.
   */
  const phone = () => window.matchMedia("(max-width: 820px)").matches
  function menuSheet() {
    const app = $("app")
    const was = app.classList.contains("menu")
    app.classList.toggle("menu", S.menu)
    if (was === S.menu || !phone()) return
    const side = $("side")
    side.setAttribute("role", S.menu ? "dialog" : "complementary")
    if (S.menu) {
      side.setAttribute("aria-modal", "true")
      side.scrollTop = 0
      setTimeout(() => side.querySelector(".brand .close")?.focus({ preventScroll: true }), 60)
    } else {
      side.removeAttribute("aria-modal")
      if (side.contains(doc.activeElement)) $("tabbar").querySelector('[data-tab="run"]')?.focus({ preventScroll: true })
    }
  }
  function closeMenu() {
    if (!S.menu) return
    S.menu = false
    render()
  }
  // the dimmed page around the sheet is the sheet's own scrim (a pseudo-element of .app)
  $("app").addEventListener("click", (e) => {
    if (S.menu && e.target === e.currentTarget) closeMenu()
  })
  // drag the sheet down by its top (handle and brand row) to close it
  ;(() => {
    const side = $("side")
    let y0 = -1
    let dy = 0
    let t0 = 0
    side.addEventListener(
      "touchstart",
      (e) => {
        if (!S.menu || !phone() || side.scrollTop > 0) return
        const top = side.getBoundingClientRect().top
        if (e.touches[0].clientY - top > 64) return
        y0 = e.touches[0].clientY
        dy = 0
        t0 = performance.now()
        side.classList.add("dragging")
      },
      { passive: true },
    )
    side.addEventListener(
      "touchmove",
      (e) => {
        if (y0 < 0) return
        // follows the finger 1:1 downwards; upwards it resists
        const d = e.touches[0].clientY - y0
        dy = d > 0 ? d : d / 6
        side.style.translate = `0 ${dy}px`
      },
      { passive: true },
    )
    const end = () => {
      if (y0 < 0) return
      y0 = -1
      side.classList.remove("dragging")
      side.style.translate = ""
      // far enough, or a quick flick down
      if (dy > 90 || (dy > 24 && dy / Math.max(1, performance.now() - t0) > 0.6)) closeMenu()
    }
    side.addEventListener("touchend", end)
    side.addEventListener("touchcancel", end)
  })()
  /** A count went up: its badge bumps once (a one-shot keyframe, restarted each time). */
  function bump(el) {
    el.classList.remove("bump")
    void el.offsetWidth
    el.classList.add("bump")
  }

  // ── render ──
  function render(routeChanged) {
    if (!S.view) {
      // where the inbox will be: skeleton cards, and the words for screen readers
      setHTML($("content"), `<div class="skel" aria-busy="true">${SKEL_CARD.repeat(3)}<span class="sr">Connecting to Baton…</span></div>`)
      return
    }
    if (!S.route.name) S.route = { name: defaultRoute(), id: "" }
    // the tab says when something needs you
    const n = needs()
    doc.title = `${n ? `(${n}) ` : ""}${S.view.title ? `${S.view.title} · ` : ""}${S.view.project ? `${S.view.project} · ` : ""}baton`
    if (n > S.announced) setHTML($("announce"), `${plural(n, "thing")} need${n === 1 ? "s" : ""} you`)
    S.announced = n
    let r = S.route
    if (r.name === "agent" && !agentById(r.id)) S.route = r = { name: "agents", id: "" }
    const sc = $("scroll")
    const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 120
    sidebar()
    runhead()
    viewMenu()
    placeAuto()
    setHTML($("bar"), bar())
    tabbar()
    setHTML(
      $("banner"),
      (S.conn === "offline" ? '<div class="banner"><span class="spin"></span> Lost the connection to Baton — reconnecting…</div>' : "") +
        wrongProjectBanner() +
        awayCard(),
    )
    const a = r.name === "agent" ? agentById(r.id) : r.name === "lead" ? S.view.lead : null
    let items = []
    if (a && S.details) items = [{ k: "details", h: `<div class="card" style="padding:0">${agentDetails(a)}</div>` }]
    else if (a) items = feedView(a)
    else if (r.name === "lead")
      items = EMPTY(
        "lead",
        "No lead in this run",
        "A lead plans, starts agents and merges their work. Start Baton with an orchestrator to have one.",
        `<button class="btn" type="button" data-go="agents">${icon("agents", "sm")} See agents</button>`,
      )
    else if (r.name === "inbox") items = inboxView()
    else if (r.name === "agents") items = agentsView()
    else if (r.name === "activity") items = activityView()
    else if (r.name === "plan") items = planView()
    else if (r.name === "changes") items = changesView()
    else if (r.name === "diff") items = diffView(r.id)
    else items = inboxView()
    const content = $("content")
    const switched = content.getAttribute("data-route") !== r.name + r.id
    if (switched) {
      content.innerHTML = ""
      content.setAttribute("data-route", r.name + r.id)
    }
    content.className = `content${a && !S.details ? " conv" : ""}`
    $("app").setAttribute("data-view", a && !S.details ? "conv" : "page")
    // a new view is just there; on a view you're watching, new rows come in one by one
    patch(content, items, !switched)
    setHTML($("insp"), inspector())
    menuSheet()
    target()
    const small = window.innerWidth < 820
    $("text").placeholder =
      a && !a.lead
        ? `Message ${a.name}…`
        : S.view.lead
          ? small
            ? "Task for the lead…"
            : "Give the lead a task, @agent a message, or /command…"
          : small
            ? "@agent or /command…"
            : "@agent a message, or /command…"
    const conv = !!a && !S.details
    if (conv && (routeChanged || nearBottom)) sc.scrollTop = sc.scrollHeight
    $("jump").hidden = !conv || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 200
    tick()
  }

  /** Who what you're typing goes to: an @mention, a /command, or this page's agent. */
  function target() {
    if (!S.view) return
    const v = $("text").value.trim()
    const r = S.route
    const a = r.name === "agent" ? agentById(r.id) : null
    const at = /^@([\w.-]+)/.exec(v)
    const to = v[0] === "/" ? "" : at ? at[1] : a ? a.name : S.view.lead ? "lead" : ""
    // steer or queue: only a choice while the agent it goes to is working
    const ta = !to ? null : to === "lead" ? S.view.lead : agentsAll().find((x) => x.name === to) || (a && a.name === to ? a : null)
    const busy = !!ta && (ta.status === "busy" || ta.status === "awaiting_approval")
    const dlv = $("dlv")
    if (dlv) {
      dlv.hidden = !busy
      dlv.querySelectorAll("[data-dlv]").forEach((b) => {
        const on = b.getAttribute("data-dlv") === S.delivery
        b.classList.toggle("on", on)
        b.setAttribute("aria-pressed", on ? "true" : "false")
      })
      dlv.style.setProperty("--dlv-i", String(Math.max(0, ["auto", "steer", "queue"].indexOf(S.delivery))))
    }
    setHTML(
      $("to"),
      v[0] === "/" ? `${icon("cmd", "xs")} <b>command</b>` : to ? `${icon("send", "xs")} to <b>${esc(to)}</b>` : `${icon("send", "xs")} <b>command</b>`,
    )
  }

  // live clocks, without redrawing anything
  function tick() {
    doc.querySelectorAll("[data-since]").forEach((el) => {
      el.textContent = dur(now() - Number(el.getAttribute("data-since")))
    })
    doc.querySelectorAll("time[data-ago]").forEach((el) => {
      el.textContent = ago(Number(el.getAttribute("data-ago")))
    })
  }
  setInterval(tick, 1000)

  // ── actions ──
  function toast(text, kind) {
    const el = doc.createElement("div")
    el.className = `toast${kind ? ` ${kind}` : ""}`
    if (kind === "err") el.setAttribute("role", "alert")
    el.innerHTML = `${kind === "err" ? icon("alert", "sm") : icon("ok", "sm")}<span>${esc(text)}</span>`
    const box = $("toasts")
    box.appendChild(el)
    // at most three at once: the oldest makes room
    const live = box.querySelectorAll(".toast:not(.out)")
    if (live.length > 3) dropToast(live[0])
    setTimeout(() => dropToast(el), kind === "err" ? 6000 : 3200)
  }
  /** A toast leaves faster than it came: it fades, shrinks a touch and blurs, then it's removed. */
  function dropToast(el) {
    if (!el.isConnected || el.classList.contains("out")) return
    el.classList.add("out")
    setTimeout(() => el.remove(), calm() ? 0 : 200)
  }
  /** Is a dialog or the command menu up (and not already on its way out)? */
  const layerOpen = () => !!$("layer").querySelector(".scrim:not(.out)")
  /** Close the dialog or command menu: the panel fades, then it's removed (at once from the keyboard). */
  function closeLayer(now) {
    const sc = $("layer").querySelector(".scrim:not(.out)")
    if (!sc) return
    if (now || calm()) return sc.remove()
    sc.classList.add("out")
    setTimeout(() => sc.remove(), 180)
  }
  /** Keyboard-driven changes happen at once: no sliding highlight for that frame. */
  function instantly(fn) {
    const root = doc.documentElement
    root.classList.add("no-motion")
    fn()
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("no-motion")))
  }
  function copy(text) {
    const done = () => {
      toast("Copied")
    }
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(done, fallback)
    fallback()
    function fallback() {
      const ta = doc.createElement("textarea")
      ta.value = text
      ta.style.position = "fixed"
      ta.style.opacity = "0"
      doc.body.appendChild(ta)
      ta.select()
      try {
        doc.execCommand("copy")
        done()
      } catch (_e) {
        toast("Couldn't copy", "err")
      }
      ta.remove()
    }
  }
  function toggle(key, el) {
    // whatever is on screen (defaults included: verbose opens everything) is what flips
    const open = el?.hasAttribute("aria-expanded") ? el.getAttribute("aria-expanded") === "true" : S.open.has(key)
    if (open) {
      S.open.delete(key)
      S.shut.add(key)
    } else {
      S.shut.delete(key)
      S.open.add(key)
    }
    store.set("open", Array.from(S.open).slice(-300))
    render()
  }
  function respond(item, decision) {
    act("/api/respond", { agentId: item.agentId, requestId: item.requestId, decision: decision }, decision === "deny" ? "Denied" : "Allowed")
  }
  function merge(id) {
    const a = agentById(id)
    dialog({
      title: `Merge ${esc(a ? a.name : "this agent")}'s changes?`,
      body: "Its work lands in the project.",
      ok: "Merge",
      done: () => {
        act("/api/merge", { agentId: id, confirm: true }).then((r) => {
          if (r)
            toast(`${a ? `${a.name}: ` : ""}merge ${r.status}${r.detail ? ` — ${r.detail}` : ""}`, r.status === "merged" || r.status === "queued" ? "" : "err")
        })
      },
    })
  }
  /** The rules learned from your corrections in this project, each with where it went and an undo. */
  function learnedList() {
    api("/api/learned").then(
      (r) => {
        const rows = r.learned
          .slice()
          .reverse()
          .map(
            (l) =>
              `<li class="dev"><span><b>${esc(l.text)}</b><br><span class="dim">${esc(l.date)} · ${esc(l.where)} · ${esc(l.source?.context || l.source?.kind || "")}: “${esc(l.source?.quote || "")}”</span></span><span><button class="btn ghost sm" type="button" data-unlearn="${esc(l.id)}">Undo</button></span></li>`,
          )
          .join("")
        dialog({
          title: "Learned from your corrections",
          body: `<ul class="devs">${rows || '<li class="dim">Nothing yet: when you correct the team, Baton offers to keep it as a rule here in the inbox.</li>'}</ul>`,
          ok: "Done",
          cancel: false,
          done: () => {},
        })
        $("layer")
          .querySelectorAll("[data-unlearn]")
          .forEach((b) => {
            b.onclick = () => {
              act("/api/learn/undo", { id: b.dataset.unlearn }, (x) => `Unlearned: ${x.learned.text}`).then(() => learnedList())
            }
          })
      },
      (e) => toast(e.message, "err"),
    )
  }
  /** Settings → paired devices: who can reach this run, and signing them out. */
  function devices() {
    api("/api/devices").then(
      (r) => {
        const row = (id, name, meta, me) =>
          `<li class="dev"><span><b>${esc(name)}</b>${me ? ' <span class="dim">· this device</span>' : ""}<br><span class="dim">${meta}</span></span><span>${id === "legacy" ? "" : `<button class="btn ghost sm" type="button" data-dev-rename="${esc(id)}">Rename</button>`}<button class="btn ghost sm" type="button" data-dev-revoke="${esc(id)}">${id === "legacy" ? "Revoke" : "Sign out"}</button></span></li>`
        const list =
          r.devices
            .map((x) =>
              row(
                x.id,
                x.name,
                `seen ${ago(x.lastSeen) === "now" ? "just now" : `${ago(x.lastSeen)} ago`} · paired ${new Date(x.createdAt).toLocaleDateString()}`,
                r.current === x.id,
              ),
            )
            .join("") + (r.legacy ? row("legacy", "Legacy link", "a shared key: works for anyone with the old link", r.current === "legacy") : "")
        dialog({
          title: "Paired devices",
          body: `<ul class="devs">${list || '<li class="dim">None yet</li>'}</ul><button class="btn bad sm" type="button" data-dev-revoke="all">Sign out everything</button>`,
          ok: "Done",
          cancel: false,
          done: () => {},
        })
        const layer = $("layer")
        layer.querySelectorAll("[data-dev-revoke]").forEach((b) => {
          b.onclick = () => {
            const id = b.dataset.devRevoke
            const body = id === "all" ? { all: true } : id === "legacy" ? { legacy: true } : { deviceId: id }
            act("/api/devices/revoke", body, "Signed out").then(() => {
              if (id === "all" || id === r.current) location.reload()
              else devices()
            })
          }
        })
        layer.querySelectorAll("[data-dev-rename]").forEach((b) => {
          b.onclick = () => {
            const id = b.dataset.devRename
            const cur = r.devices.find((x) => x.id === id)
            dialog({
              title: "Rename device",
              label: "Name",
              input: cur ? cur.name : "",
              ok: "Rename",
              done: (v) => {
                if (v) act("/api/devices/rename", { deviceId: id, name: v }).then(devices)
                else devices()
              },
            })
          }
        })
      },
      (e) => toast(e.message, "err"),
    )
  }
  function submit(text, delivery) {
    // a message shows up as a pending bubble (then in the conversation): only commands need a toast
    return act(
      "/api/submit",
      delivery && delivery !== "auto" ? { text: text, delivery: delivery } : { text: text },
      (r) => r.output || (r.inputIds?.length ? "" : `Sent to ${r.routedTo?.length ? r.routedTo.join(", ") : "the lead"}`),
    )
  }
  /** "Baton is running in ~ — wrong project?" with Move (to the suggested folder) and Ignore. */
  function wrongProjectBanner() {
    const w = S.view?.wrongProject
    if (!w || S.conn === "offline") return ""
    return (
      `<div class="banner">${esc(`Baton is running in ${w.root} — wrong project?`)}<span class="spacer"></span>` +
      (w.guess ? `<button class="btn ghost" type="button" data-wp="move">Move to ${esc(w.guess)}</button>` : "") +
      '<button class="btn ghost" type="button" data-wp="ignore">Ignore</button></div>'
    )
  }

  function moveProject(workers) {
    const w = S.view?.wrongProject
    if (!w?.guess) return
    act("/api/project/move", Object.assign({ confirm: true }, workers ? { workers: workers } : {})).then((r) => {
      if (!r) return
      if (r.ok) return toast(`Moving to ${r.to} — open the web view again from there (baton web)`)
      if (r.workers?.length)
        return dialog({
          title: "Workers are still running",
          body: esc(`${r.workers.join(", ")} still work in ${w.root}. Stop them and move? (To merge their work first, use /move --merge in the terminal.)`),
          ok: "Stop them and move",
          danger: true,
          done: () => moveProject("stop"),
        })
      toast(r.error || "Could not move", "err")
    })
  }

  function dialog(opts) {
    const layer = $("layer")
    layer.innerHTML =
      '<div class="scrim"><form class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-t"><h3 id="dlg-t">' +
      opts.title +
      "</h3><p>" +
      (opts.body || "") +
      "</p>" +
      (opts.input != null
        ? `${opts.label ? `<label for="dlg-v">${esc(opts.label)}</label>` : ""}<input class="field" id="dlg-v" name="v" autocomplete="off" placeholder="${esc(opts.placeholder || "")}" value="${esc(opts.input)}"${opts.label ? "" : ` aria-label="${esc(opts.title)}"`}>`
        : "") +
      '<div class="acts">' +
      (opts.cancel === false ? "" : `<button class="btn ghost" type="button" data-x>${esc(opts.cancel || "Cancel")}</button>`) +
      '<button class="btn ' +
      (opts.danger ? "bad" : "pri") +
      '" type="submit">' +
      esc(opts.ok || "OK") +
      "</button></div></form></div>"
    const f = layer.querySelector("form")
    const close = () => {
      closeLayer()
    }
    f.onsubmit = (e) => {
      e.preventDefault()
      const v = f.v ? f.v.value.trim() : ""
      close()
      opts.done(v)
    }
    layer.querySelector(".scrim").onclick = (e) => {
      if (e.target === e.currentTarget && opts.cancel !== false) close()
    }
    const x = layer.querySelector("[data-x]")
    if (x) x.onclick = close
    setTimeout(() => {
      ;(f.v || f.querySelector("[type=submit]")).focus()
    }, 20)
  }
  function setVerbose(on) {
    S.verbose = on
    store.set("verbose", on)
    // what you opened or closed by hand gives way to the new default
    S.open.clear()
    S.shut.clear()
    store.set("open", [])
    render()
  }
  function setAutonomy(mode) {
    const run = () => {
      act("/api/autonomy", { mode: mode }, `Autonomy: ${mode}`)
    }
    if (mode === "yolo")
      dialog({
        title: "Switch to YOLO?",
        body: "Every agent acts without asking and without a sandbox until you switch back.",
        ok: "Switch to YOLO",
        danger: true,
        done: run,
      })
    else run()
  }
  function stopAgent(id) {
    const a = agentById(id)
    if (!a) return
    dialog({
      title: `Stop ${esc(a.name)}?`,
      body: "It stops working. Unmerged changes stay in its worktree.",
      ok: "Stop agent",
      danger: true,
      done: () => {
        submit(`/kill ${a.name}`)
      },
    })
  }

  // ── while you were away: back after 5+ minutes hidden, a card says what happened meanwhile ──
  const AWAY_MS = 5 * 60_000
  function awayCard() {
    const g = S.away
    if (!g) return ""
    const row = (cls, ic, text) => `<li class="${cls}">${icon(ic, "xs")}<span>${esc(text)}</span></li>`
    const who = (x) => `${x.agent}${x.detail ? `: ${x.detail}` : ""}`
    const rows = [
      ...g.merged.map((x) => row("ok", "ok", `${x.agent} merged ${plural(x.files, "file")}`)),
      ...g.failed.map((x) => row("bad", "alert", `${who(x)}`)),
      ...g.completed.slice(0, 4).map((x) => row("ok", "ok", who(x))),
      ...g.reviews.map((x) =>
        row(x.verdict === "approve" ? "ok" : "bad", "ok", `${x.reviewer} ${x.verdict === "approve" ? "approved" : "asked for changes on"} ${x.agent}`),
      ),
      ...(g.questionsWaiting.length ? [row("wait", "inbox", `${plural(g.questionsWaiting.length, "question")} waiting for you`)] : []),
      ...(g.approvalsWaiting.length ? [row("wait", "inbox", `${plural(g.approvalsWaiting.length, "approval")} waiting for you`)] : []),
      ...(g.planWaiting ? [row("wait", "inbox", "The plan is waiting for your approval")] : []),
    ]
    return (
      '<section class="away" aria-label="While you were away"><div class="away-h"><b>While you were away</b><span class="faint">' +
      esc(g.headline) +
      '</span><span class="grow"></span><button class="btn ghost icon sm" type="button" data-away-close aria-label="Dismiss">' +
      icon("x", "xs") +
      "</button></div>" +
      (rows.length ? `<ul>${rows.slice(0, 8).join("")}</ul>` : "") +
      "</section>"
    )
  }
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") {
      S.hiddenAt = now()
      return
    }
    const since = S.hiddenAt
    S.hiddenAt = 0
    if (!since || now() - since < AWAY_MS) return
    api(`/api/digest?since=${since}`).then(
      (r) => {
        if (!r.digest || r.digest.empty) return
        S.away = r.digest
        render()
      },
      () => {},
    )
  })

  // the View menu closes on a click anywhere else, and on Escape
  doc.addEventListener("pointerdown", (e) => {
    if (S.viewMenu && !e.target.closest?.("#vmenu, [data-viewmenu]")) {
      S.viewMenu = false
      viewMenu()
    }
  })
  doc.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && S.viewMenu) {
      S.viewMenu = false
      viewMenu()
      doc.querySelector("[data-viewmenu]")?.focus()
    }
  })
  doc.addEventListener("click", (e) => {
    const t = e.target.closest("button, a, [data-agent], [data-go]")
    if (!t) return
    const d = t.dataset
    if (t.hasAttribute("data-away-close")) {
      S.away = null
      return render()
    }
    if (d.toggle) return toggle(d.toggle, t)
    if (d.full) return openFull(d.full, d.fullResult, d.fullFrom)
    if (t.hasAttribute("data-coord")) {
      e.preventDefault()
      S.coord = true
      store.set("coord", true)
      toast("Showing coordination calls · hide them from the command menu")
      return render()
    }
    if (d.copyPre !== undefined) return copy(t.closest(".code").querySelector("code").textContent)
    if (d.copy) {
      const r = S.route
      const owner = r.name === "agent" ? r.id : r.name === "lead" ? S.view.lead?.id : ""
      const tool = (S.feeds[owner] || []).find((x) => x.id === d.copy)
      return tool && copy(tool.output || "")
    }
    if (d.go) return go(d.go)
    if (d.mode) return setAutonomy(d.mode)
    if (d.filter) {
      e.preventDefault()
      S.filter = d.filter
      store.set("filter", d.filter)
      return render()
    }
    if (d.merge) return merge(d.merge)
    if (d.rvopen) return go("diff", d.rvopen)
    if (d.rvc) return rvComment(d.rvc)
    if (d.rvsend) return rvSend(d.rvsend)
    if (d.rvx) {
      rvState(d.rvx).sel = null
      return render()
    }
    if (d.rvr) {
      const st = rvState(d.rvid)
      st.comments = st.comments.filter((c) => c.id !== d.rvr)
      rvSave()
      return render()
    }
    if (d.int) return act("/api/interrupt", { agentId: d.int }, "Interrupted")
    if (d.cancel) {
      t.disabled = true
      return act("/api/cancel", { inputId: d.cancel }, "Message cancelled").then(() => (t.disabled = false))
    }
    if (d.edit) {
      // back into the composer to change it: it leaves the queue, sending it again queues it again
      const p = (S.view.pending || []).find((x) => x.id === d.edit)
      if (!p) return
      t.disabled = true
      return act("/api/cancel", { inputId: p.id }).then((r) => {
        t.disabled = false
        if (!r) return
        const a = S.route.name === "agent" ? agentById(S.route.id) : null
        $("text").value = p.to && !(a && a.id === p.agentId) ? `@${p.to} ${p.text}` : p.text
        grow()
        $("text").focus()
      })
    }
    if (d.qsend) return sendAnswers(d.qsend, d.qagent)
    if (d.qdecline) return postAnswer(d.qdecline, d.qagent, { decline: true }, "Question declined")
    if (d.kill) return stopAgent(d.kill)
    if (d.lo) {
      const item = S.view.attention[Number(d.i)]
      if (item?.batchId) return decideLeftovers(item, d.lo)
      return
    }
    if (d.loend) return act("/api/leftovers/end", { pid: Number(d.loend) }, (r) => (r.ok ? `Ended ${r.name || "it"}` : "Couldn't end it")).then(pollMemory)
    if (d.sleep)
      return act("/api/sleep", { agentId: d.sleep }, (r) => (r.ok ? "Asleep: wakes on the next message" : `Can't sleep: ${r.reason || "not now"}`)).then(
        pollMemory,
      )
    if (d.cmd !== undefined) {
      if (d.cmd) $("text").value = d.cmd
      S.menu = false
      $("app").classList.remove("menu")
      return $("text").focus()
    }
    if (d.wp === "ignore")
      return act("/api/project/ignore", {}, "Ok — Baton won't ask about this folder again").then(() => {
        S.view.wrongProject = undefined
        render()
      })
    if (d.wp === "move") {
      const w = S.view.wrongProject
      return dialog({
        title: "Move this session",
        body: esc(`Baton moves the lead, its queued messages and the plan from ${w.root} to ${w.guess}.`),
        ok: "Move",
        done: () => moveProject(),
      })
    }
    if (t.hasAttribute("data-palette")) return viewOnly ? undefined : palette()
    if (t.hasAttribute("data-learned")) return viewOnly ? undefined : learnedList()
    if (t.hasAttribute("data-viewmenu")) {
      S.viewMenu = !S.viewMenu
      return viewMenu()
    }
    if (t.hasAttribute("data-coordsw")) {
      S.coord = !S.coord
      store.set("coord", S.coord)
      return render()
    }
    if (t.hasAttribute("data-foldall")) {
      // back to one line each: forget which notes were opened by hand
      for (const k of Array.from(S.open)) if (k.indexOf("h:") === 0) S.open.delete(k)
      store.set("open", Array.from(S.open).slice(-300))
      S.viewMenu = false
      return render()
    }
    if (t.hasAttribute("data-verbose")) return setVerbose(!S.verbose)
    if (t.hasAttribute("data-plan-send")) return viewOnly ? undefined : sendPlanNote()
    if (t.hasAttribute("data-dismiss-all"))
      return dismiss(
        inbox()
          .map((x) => x.a)
          .filter((a) => DISMISSABLE[a.kind]),
      )
    if (t.hasAttribute("data-restore")) {
      S.dismissed.clear()
      store.set("dismissed", [])
      return render()
    }
    if (t.hasAttribute("data-menu")) {
      S.menu = !S.menu
      return render()
    }
    if (t.hasAttribute("data-details")) {
      S.details = !S.details
      return render()
    }
    if (d.a) {
      const item = S.view.attention[Number(d.i)]
      if (!item) return
      if (d.a === "open") return go("agent", item.agentId)
      if (d.a === "dismiss") return dismiss([item])
      if (d.a === "merge") return merge(item.agentId)
      if (d.a === "spec-ok") return act("/api/spec", { approve: true }, "Spec approved")
      if (d.a === "spec-no")
        return dialog({
          title: "Request changes to the spec",
          body: "Tell the lead what to change in the spec or its tests.",
          input: "",
          placeholder: "e.g. also cover an empty input; drop the CLI flag",
          ok: "Send to the lead",
          done: (why) => {
            act("/api/spec", { approve: false, notes: why || "changes requested" }, "Sent back to the lead")
          },
        })
      if (d.a === "plan-ok") return act("/api/plan", { approve: true }, "Plan approved")
      if (d.a === "deny-why")
        return dialog({
          title: "Deny, saying why",
          body: "The agent is told why. Baton may offer to keep it as a rule.",
          input: "",
          placeholder: "e.g. we use bun, not npm",
          ok: "Deny",
          danger: true,
          done: (why) => {
            act("/api/respond", { agentId: item.agentId, requestId: item.requestId, decision: "deny", reason: why || undefined }, "Denied")
          },
        })
      if (d.a === "learn-note" || d.a === "learn-skill" || d.a === "learn-rule") {
        const target = d.a.slice(6)
        const text = learnEdits.get(item.requestId)
        return act("/api/learn/apply", { offerId: item.requestId, target, text }, (r) => {
          learnEdits.delete(item.requestId)
          return `Learned: ${r.learned.text} (${r.learned.where})${r.warning ? ` — ${r.warning}` : ""}`
        })
      }
      if (d.a === "learn-edit")
        return dialog({
          title: "Edit the rule",
          body: "Word it so it holds next time: the class of cases, with this project's names.",
          input: learnEdits.get(item.requestId) || item.learn?.text || "",
          ok: "Save",
          done: (text) => {
            if (text) learnEdits.set(item.requestId, text)
            render()
          },
        })
      if (d.a === "learn-x") return act("/api/learn/dismiss", { offerId: item.requestId }, "Dismissed — Baton won't offer that again")
      if (d.a === "plan-no")
        return dialog({
          title: "Reject the plan",
          body: "Tell the lead what to change (optional).",
          input: "",
          placeholder: "e.g. split the API work into two tasks",
          ok: "Reject plan",
          danger: true,
          done: (why) => {
            act("/api/plan", { approve: false, notes: why || undefined }, "Plan rejected")
          },
        })
      return respond(item, d.a)
    }
    if (d.agent) return go(d.agent === S.view.lead?.id ? "lead" : "agent", d.agent === S.view.lead?.id ? "" : d.agent)
  })
  // agent cards open with Enter or Space like the links they are
  doc.addEventListener("keydown", (e) => {
    const t = e.target
    if ((e.key === "Enter" || e.key === " ") && t?.classList?.contains("card") && t.dataset.agent) {
      e.preventDefault()
      t.click()
    }
  })
  // on a phone, the on-screen keyboard takes the bottom of the screen: give the composer the tab bar's room
  const text0 = $("text")
  text0.addEventListener("focus", () => {
    if (window.matchMedia("(max-width: 820px)").matches) doc.body.classList.add("kb")
  })
  text0.addEventListener("blur", () => {
    doc.body.classList.remove("kb")
  })
  $("scroll").addEventListener("scroll", () => {
    const sc = $("scroll")
    const a = S.route.name === "agent" || S.route.name === "lead"
    $("jump").hidden = !a || S.details || sc.scrollHeight - sc.scrollTop - sc.clientHeight < 200
  })
  $("jump").onclick = () => {
    $("scroll").scrollTop = 1e9
  }

  // ── composer ──
  const COMMANDS = [
    ["/spawn", "start agents — /spawn codex 2"],
    ["/new", "end this chat and start an empty one"],
    ["/effort", "reasoning effort — /effort claude-1 high"],
    ["/kill", "stop an agent"],
    ["/interrupt", "interrupt an agent (or all)"],
    ["/merge", "merge an agent's work"],
    ["/review", "ask another agent to review"],
    ["/diff", "show an agent's changes"],
    ["/undo", "undo the last merge"],
    ["/sync", "bring an agent up to date with the project"],
    ["/plan", "show the plan"],
    ["/approve", "approve the plan"],
    ["/deny", "reject the plan"],
    ["/autonomy", "normal · auto · yolo · ask"],
    ["/model", "set an agent's model"],
    ["/rename", "rename an agent"],
    ["/label", "label an agent"],
    ["/team", "start a team"],
    ["/recipe", "run a recipe"],
    ["/issue", "work on a GitHub issue"],
    ["/pr", "open a pull request from what was merged"],
    ["/notes", "team notes"],
    ["/agents", "list agents"],
    ["/btw", "ask an agent's context on the side (it never sees it)"],
  ]
  const text = $("text")
  function grow() {
    text.style.height = "auto"
    text.style.height = `${Math.min(text.scrollHeight, 220)}px`
  }
  /** Commands whose first argument is an agent: complete its name after the space. */
  const AGENT_ARG = { "/kill": 1, "/interrupt": 1, "/merge": 1, "/review": 1, "/diff": 1, "/sync": 1, "/model": 1, "/rename": 1, "/label": 1, "/btw": 1 }
  /** Candidates ranked by fuzzy match against q: [{ c, hits }], best first, ties in input order. */
  function rank(list, q, key) {
    return list
      .map((c, i) => ({ c, i, m: lib.fuzzyMatch(q, key(c)) }))
      .filter((x) => x.m)
      .sort((x, y) => y.m.score - x.m.score || x.i - y.i)
      .map((x) => ({ c: x.c, hits: x.m.positions }))
  }
  const agentNames = () => agentsAll().map((a) => ({ n: a.lead ? "lead" : a.name, a }))
  const agentLine = (a) => `${statusText(a)} · ${a.model || a.adapter}${a.label && !a.lead ? ` · ${a.label}` : ""}`
  /**
   * What fits where the cursor is: /commands at the start, an agent after a command that takes
   * one, @agents and @files anywhere. Each: { label, d, hits (into label), insert }.
   */
  function suggestions() {
    const v = text.value.slice(0, text.selectionStart)
    const at = /(^|\s)@([^\s@`]*)$/.exec(v)
    if (at && S.view) {
      const q = at[2]
      const from = v.length - q.length - 1
      const list = []
      // names can't contain "/": a path query only lists files
      if (q.indexOf("/") < 0)
        rank([{ n: "all", a: null }].concat(agentNames()), q, (x) => x.n)
          .slice(0, 6)
          .forEach((x) => {
            list.push({ label: `@${x.c.n}`, d: x.c.a ? agentLine(x.c.a) : "everyone working", hits: x.hits.map((h) => h + 1), insert: `@${x.c.n} ` })
          })
      if (q.length || !list.length) {
        const got = S.files.get(q)
        if (got)
          got
            .filter((f) => f.path !== q)
            .slice(0, Math.max(0, 10 - list.length))
            .forEach((f) => {
              list.push({ label: `@${f.path}`, d: "file", hits: f.hits.map((h) => h + 1), insert: `@${f.path} `, file: f.path })
            })
        else fetchFiles(q)
      }
      return { from, list }
    }
    const arg = /^(\/[\w-]+)\s+([\w.-]*)$/.exec(v)
    if (arg && AGENT_ARG[arg[1]] && S.view) {
      return {
        from: v.length - arg[2].length,
        list: rank(
          agentNames().filter((x) => !x.a.lead),
          arg[2],
          (x) => x.n,
        )
          .slice(0, 8)
          .map((x) => ({ label: x.c.n, d: agentLine(x.c.a), hits: x.hits, insert: `${x.c.n} ` })),
      }
    }
    const sl = /^\/([\w-]*)$/.exec(v)
    if (sl) {
      return {
        from: 0,
        list: rank(COMMANDS, sl[1], (c) => c[0].slice(1))
          .slice(0, 10)
          .map((x) => ({ label: x.c[0], d: x.c[1], hits: x.hits.map((h) => h + 1), insert: `${x.c[0]} ` })),
      }
    }
    return null
  }
  /** @path completions come from the daemon (git ls-files): fetched once per query, a beat after you stop typing. */
  let filesTimer = 0
  function fetchFiles(q) {
    clearTimeout(filesTimer)
    filesTimer = setTimeout(() => {
      if (S.files.has(q)) return
      api(`/api/files?q=${encodeURIComponent(q)}`).then(
        (r) => {
          if (S.files.size > 60) S.files.clear()
          S.files.set(q, r.files || [])
          // still the word being typed: show them
          const cur = /(^|\s)@([^\s@`]*)$/.exec(text.value.slice(0, text.selectionStart))
          if (cur && cur[2] === q && doc.activeElement === text) showSuggest()
        },
        () => {
          S.files.set(q, [])
        },
      )
    }, 120)
  }
  function showSuggest() {
    const s = suggestions()
    S.sugg = s?.list.length ? { from: s.from, list: s.list, i: 0 } : null
    drawSuggest()
  }
  /** A label with the characters the query matched in bold. */
  function marked(label, hits) {
    const on = new Set(hits || [])
    let h = ""
    for (let i = 0; i < label.length; i++) h += on.has(i) ? `<mark>${esc(label[i])}</mark>` : esc(label[i])
    return h
  }
  function drawSuggest() {
    const box = $("suggest")
    if (!S.sugg) {
      box.hidden = true
      text.removeAttribute("aria-activedescendant")
      return
    }
    box.hidden = false
    box.innerHTML = S.sugg.list
      .map(
        (x, i) =>
          `<div class="sg${i === S.sugg.i ? " on" : ""}${x.file ? " file" : ""}" id="sg-${i}" role="option" aria-selected="${i === S.sugg.i}" data-sg="${i}"><b title="${esc(x.label)}">${marked(x.label, x.hits)}</b><span>${esc(x.d)}</span></div>`,
      )
      .join("")
    text.setAttribute("aria-activedescendant", `sg-${S.sugg.i}`)
    box.querySelector(".sg.on")?.scrollIntoView({ block: "nearest" })
  }
  function accept(i) {
    const s = S.sugg
    if (!s) return
    const pick = s.list[i]
    const before = text.value.slice(0, s.from)
    const after = text.value.slice(text.selectionStart).replace(/^\S*\s?/, "")
    if (pick.file) S.picked.add(pick.file)
    text.value = before + pick.insert + after
    const pos = (before + pick.insert).length
    text.setSelectionRange(pos, pos)
    S.sugg = null
    drawSuggest()
    grow()
    target()
    text.focus()
  }
  $("suggest").addEventListener("mousedown", (e) => {
    const el = e.target.closest("[data-sg]")
    if (!el) return
    e.preventDefault()
    accept(Number(el.getAttribute("data-sg")))
  })

  // long pastes: a chip in the message, the full text when it's sent
  function drawPastes() {
    // a chip deleted from the text is gone
    S.pastes = S.pastes.filter((p) => text.value.indexOf(p.label) >= 0)
    const box = $("pastes")
    box.hidden = !S.pastes.length
    setHTML(
      box,
      S.pastes
        .map(
          (p) =>
            `<span class="pchip" title="${esc(p.text.slice(0, 600))}">${icon("read", "xs")}<span>${esc(p.label.slice(1, -1))}</span><button type="button" class="x" data-unpaste="${p.n}" aria-label="Remove ${esc(p.label.slice(1, -1))}">${icon("x", "xs")}</button></span>`,
        )
        .join(""),
    )
  }
  text.addEventListener("paste", (e) => {
    const t = e.clipboardData?.getData("text/plain") || ""
    if (!lib.isLongPaste(t)) return
    e.preventDefault()
    const n = ++S.pasteN
    const label = lib.pasteLabel(n, t)
    S.pastes.push({ n, text: t, label })
    const a = text.selectionStart
    const b = text.selectionEnd
    const pad = a > 0 && !/\s/.test(text.value[a - 1]) ? " " : ""
    text.value = `${text.value.slice(0, a)}${pad}${label} ${text.value.slice(b)}`
    const pos = a + pad.length + label.length + 1
    text.setSelectionRange(pos, pos)
    grow()
    target()
    drawPastes()
  })
  $("pastes").addEventListener("click", (e) => {
    const b = e.target.closest("[data-unpaste]")
    if (!b) return
    const p = S.pastes.find((x) => String(x.n) === b.dataset.unpaste)
    if (p) text.value = text.value.replace(`${p.label} `, "").replace(p.label, "")
    drawPastes()
    grow()
    text.focus()
  })

  text.addEventListener("input", () => {
    grow()
    showSuggest()
    target()
    if (S.pastes.length) drawPastes()
    S.hist = -1
  })
  /** One step through what you sent before on this device (↑ older, ↓ newer, back to your draft). */
  function recall(dir) {
    if (dir < 0) {
      if (S.hist + 1 >= S.sent.length) return false
      if (S.hist < 0) S.draft = text.value
      S.hist++
    } else {
      if (S.hist < 0) return false
      S.hist--
    }
    text.value = S.hist >= 0 ? S.sent[S.sent.length - 1 - S.hist] : S.draft
    const end = text.value.length
    text.setSelectionRange(end, end)
    grow()
    target()
    return true
  }
  text.addEventListener("keydown", (e) => {
    if (S.sugg) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        S.sugg.i = (S.sugg.i + (e.key === "ArrowDown" ? 1 : S.sugg.list.length - 1)) % S.sugg.list.length
        return drawSuggest()
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault()
        return accept(S.sugg.i)
      }
      if (e.key === "Escape") {
        S.sugg = null
        return drawSuggest()
      }
    }
    // backspace right after a chip takes the whole chip
    if (e.key === "Backspace" && S.pastes.length && text.selectionStart === text.selectionEnd) {
      const before = text.value.slice(0, text.selectionStart)
      const p = S.pastes.find((x) => before.endsWith(x.label) || before.endsWith(`${x.label} `))
      if (p) {
        e.preventDefault()
        const cut = before.endsWith(`${p.label} `) ? p.label.length + 1 : p.label.length
        const at = text.selectionStart - cut
        text.value = text.value.slice(0, at) + text.value.slice(text.selectionStart)
        text.setSelectionRange(at, at)
        drawPastes()
        grow()
        return
      }
    }
    // earlier messages, like a shell: ↑ on the first line, ↓ on the last
    if (e.key === "ArrowUp" && !e.shiftKey && !text.value.slice(0, text.selectionStart).includes("\n")) {
      if (recall(-1)) e.preventDefault()
      return
    }
    if (e.key === "ArrowDown" && !e.shiftKey && S.hist >= 0 && !text.value.slice(text.selectionEnd).includes("\n")) {
      if (recall(1)) e.preventDefault()
      return
    }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !("ontouchstart" in window && window.innerWidth < 820)) {
      e.preventDefault()
      $("composer").requestSubmit()
    }
    if (e.key === "Escape") text.blur()
  })
  text.addEventListener("blur", () => {
    setTimeout(() => {
      S.sugg = null
      drawSuggest()
    }, 120)
  })
  /**
   * A message that starts with @name goes to that agent: one that starts with a file you picked
   * is for the lead, so those mentions are quoted.
   */
  function quoteLeadingFiles(t) {
    let head = ""
    let rest = t
    for (let m = /^@(\S+)(\s*)/.exec(rest); m; m = /^@(\S+)(\s*)/.exec(rest)) {
      const tok = m[1].replace(/[,.;:!?)]+$/, "")
      if (!S.picked.has(tok)) break
      head += `\`@${tok}\`${m[0].slice(1 + tok.length)}`
      rest = rest.slice(m[0].length)
    }
    return head + rest
  }
  $("dlv")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-dlv]")
    if (!b) return
    S.delivery = b.getAttribute("data-dlv")
    target()
    $("text").focus()
  })
  $("composer").addEventListener("submit", (e) => {
    e.preventDefault()
    const typed = text.value.trim()
    if (!typed) return
    const t = quoteLeadingFiles(lib.expandPastes(typed, S.pastes)).trim()
    const a = S.route.name === "agent" ? agentById(S.route.id) : null
    // on an agent's page, plain text goes to that agent
    const send = a && t[0] !== "@" && t[0] !== "/" ? `@${a.name} ${t}` : t
    // history keeps what you'd want to send again: the full text, not a chip that no longer means anything
    S.sent = S.sent
      .filter((x) => x !== t)
      .concat([t])
      .slice(-50)
    store.set(
      "sent",
      S.sent.map((x) => (x.length > 20000 ? x.slice(0, 20000) : x)),
    )
    S.hist = -1
    S.draft = ""
    S.pastes = []
    text.value = ""
    drawPastes()
    grow()
    const dlv = $("dlv")
    submit(send, dlv && !dlv.hidden ? S.delivery : "auto")
    S.delivery = "auto"
    target()
    $("scroll").scrollTop = 1e9
  })

  // ── command palette ──
  function paletteItems() {
    const v = S.view
    const items = [
      [
        "Go to",
        "Inbox",
        "inbox",
        () => {
          go("inbox")
        },
        "I",
      ],
      [
        "Go to",
        "Lead",
        "lead",
        () => {
          go("lead")
        },
        "L",
      ],
      [
        "Go to",
        "Agents",
        "agents",
        () => {
          go("agents")
        },
        "A",
      ],
      [
        "Go to",
        "Activity",
        "activity",
        () => {
          go("activity")
        },
        "T",
      ],
      [
        "Go to",
        "Plan",
        "plan",
        () => {
          go("plan")
        },
        "P",
      ],
      [
        "Go to",
        "Changes",
        "changes",
        () => {
          go("changes")
        },
        "C",
      ],
    ]
    if (v)
      v.agents.forEach((a) => {
        items.push([
          "Agents",
          `${a.name} — ${statusText(a)}`,
          "agents",
          () => {
            go("agent", a.id)
          },
          a.model || a.adapter,
        ])
        if (a.workspace?.files.length && a.workspace.mode === "worktree")
          items.push([
            "Actions",
            `Merge ${a.name}`,
            "merge",
            () => {
              merge(a.id)
            },
            `+${a.workspace.added} −${a.workspace.removed}`,
          ])
        if (a.status === "busy")
          items.push([
            "Actions",
            `Interrupt ${a.name}`,
            "stop",
            () => {
              act("/api/interrupt", { agentId: a.id }, `Interrupted ${a.name}`)
            },
            "",
          ])
      })
    LEVELS.forEach((l) => {
      items.push([
        "Autonomy",
        `Autonomy: ${l[1]}`,
        "bolt",
        () => {
          setAutonomy(l[0])
        },
        l[2],
      ])
    })
    items.push([
      "View",
      `${S.coord ? "Hide" : "Show"} coordination calls`,
      "eye",
      () => {
        S.coord = !S.coord
        store.set("coord", S.coord)
        render()
      },
      "messages, waits and merges between agents",
    ])
    items.push([
      "View",
      S.verbose ? "Hide thoughts and full tool output" : "Show thoughts and full tool output",
      "think",
      () => {
        setVerbose(!S.verbose)
      },
      "verbose: thinking open, every tool call expanded",
    ])
    items.push([
      "View",
      "Expand everything here",
      "chev",
      () => {
        doc.querySelectorAll("#content [data-toggle]").forEach((b) => {
          S.open.add(b.dataset.toggle)
          S.shut.delete(b.dataset.toggle)
        })
        render()
      },
      "",
    ])
    items.push([
      "View",
      "Collapse everything",
      "chev",
      () => {
        S.open.clear()
        store.set("open", [])
        render()
      },
      "",
    ])
    items.push(["You", `Change your name (${S.me || "web"})`, "agents", askName, "shown to others watching"])
    items.push(["You", "Paired devices", "device", devices, "see who can reach this run, rename or sign them out"])
    // one heading per group, in the order groups first appear
    const groups = []
    items.forEach((x) => {
      if (groups.indexOf(x[0]) < 0) groups.push(x[0])
    })
    return groups.flatMap((g) => items.filter((x) => x[0] === g))
  }
  function palette() {
    const layer = $("layer")
    const all = paletteItems()
    let sel = 0
    let shown = all
    layer.innerHTML =
      '<div class="scrim"><div class="pal" role="dialog" aria-modal="true" aria-label="Command menu"><input placeholder="Type a command, an agent, a view…" autocomplete="off" aria-label="Search commands" role="combobox" aria-expanded="true" aria-controls="pal-l"><div class="pal-l" id="pal-l" role="listbox"></div></div></div>'
    const input = layer.querySelector("input")
    const list = layer.querySelector(".pal-l")
    const close = () => {
      closeLayer()
    }
    const draw = () => {
      const q = input.value.toLowerCase().trim()
      shown = all.filter((x) => {
        const hay = `${x[0]} ${x[1]} ${x[4]}`.toLowerCase()
        return q.split(/\s+/).every((w) => hay.indexOf(w) >= 0)
      })
      sel = Math.min(sel, Math.max(0, shown.length - 1))
      let g = ""
      list.innerHTML = shown.length
        ? shown
            .map((x, i) => {
              const head = x[0] !== g ? `<div class="pal-g">${esc(x[0])}</div>` : ""
              g = x[0]
              return `${head}<div class="pal-i${i === sel ? " on" : ""}" role="option" aria-selected="${i === sel}" data-pi="${i}">${icon(x[2], "sm")}<span>${esc(x[1])}</span><small>${esc(x[4] || "")}</small></div>`
            })
            .join("")
        : '<div class="pal-g">Nothing matches</div>'
      const on = list.querySelector(".pal-i.on")
      if (on) on.scrollIntoView({ block: "nearest" })
    }
    const run = (i) => {
      const x = shown[i]
      close()
      if (x) x[3]()
    }
    input.addEventListener("input", () => {
      sel = 0
      draw()
    })
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        sel = (sel + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % Math.max(1, shown.length)
        draw()
      } else if (e.key === "Enter") {
        e.preventDefault()
        run(sel)
      } else if (e.key === "Escape") close()
    })
    list.addEventListener("click", (e) => {
      const el = e.target.closest("[data-pi]")
      if (el) run(Number(el.getAttribute("data-pi")))
    })
    layer.querySelector(".scrim").addEventListener("click", (e) => {
      if (e.target === e.currentTarget) close()
    })
    draw()
    input.focus()
  }

  // ── keyboard ──
  doc.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault()
      if (viewOnly) return
      if (layerOpen()) closeLayer(true)
      else palette()
      return
    }
    if (e.key === "Escape" && layerOpen()) {
      closeLayer(true)
      return
    }
    if (e.key === "Escape" && S.menu) {
      S.menu = false
      return render()
    }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(doc.activeElement?.tagName)
    if (typing || e.ctrlKey || e.metaKey || e.altKey || layerOpen() || !S.view) return
    const k = e.key.toLowerCase()
    const nav = { i: "inbox", l: "lead", a: "agents", t: "activity", p: "plan", c: "changes" }
    if (nav[k]) return instantly(() => go(nav[k]))
    if (k === "/" || k === "m") {
      e.preventDefault()
      return text.focus()
    }
    if (S.route.name === "inbox" && (k === "y" || k === "n")) {
      const item = S.view.attention.find((a) => a.kind === "approval")
      if (item) respond(item, k === "y" ? "allow" : "deny")
    }
  })

  // ── who's watching ──
  function askName(then) {
    dialog({
      title: "What’s your name?",
      label: "Your name",
      body: "Others watching this run see it next to what you send and approve.",
      input: S.me || "",
      placeholder: "e.g. Sam",
      ok: "Continue",
      cancel: S.me ? "Cancel" : false,
      done: (v) => {
        S.me = (v || S.me || "web").slice(0, 40)
        store.set("name", S.me)
        if (typeof then === "function") then()
        else render()
      },
    })
  }

  // ── start ──
  render()
  if (S.me) connect()
  else askName(connect)
}
