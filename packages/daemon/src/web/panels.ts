// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/** What frames the conversation: the team on the left, the header, the actions on the right, a phone's tab bar. */
export function webPanels(W) {
  const { S, $, doc, esc, icon, plural, delta, setHTML, api, lib } = W

  // ── left ──
  const CONN = { live: "", connecting: "Connecting…", offline: "Reconnecting…" }
  function drawConn() {
    for (const el of doc.querySelectorAll("[data-conn]")) {
      el.classList.toggle("off", S.conn !== "live")
      setHTML(el, S.conn === "live" ? "" : `<span class="spin"></span>${CONN[S.conn]}`)
    }
  }
  function sidebar() {
    const v = S.view
    const at = `<b title="${esc(v.project || "")}">${esc(v.project || "project")}</b><span title="${esc(v.branch || "")}">${icon("branch")}${esc(v.branch || "no branch")}</span>`
    setHTML(
      $("proj"),
      S.projects.length > 1
        ? `<button class="proj-b" type="button" data-projects aria-haspopup="dialog" title="Open another project">${at}${icon("chev", "chev")}</button>`
        : at,
    )
    setHTML($("teamActs"), W.teamActions())
    setHTML($("agentsNav"), W.tree())
    const m = lib.spending(v.totals.costUsd, v.forecast)
    setHTML(
      $("foot"),
      `<span class="num"><b>${W.money(m.spent)}</b>${m.limit ? ` of ${W.money(m.limit)}` : " so far"}</span><span class="who-w" title="${esc((v.viewers || []).join(", "))}">${esc(
        lib.watchersText(v.watchers || (v.viewers || []).map((n) => ({ name: n })), S.me, 2),
      )}</span>`,
    )
  }

  // ── header ──
  const TABS = [
    ["chat", "Chat"],
    ["live", "Live"],
    ["inbox", "Needs you"],
    ["changes", "Changes"],
    ["plan", "Plan"],
    ["activity", "Messages"],
  ]
  const tabOf = (r) => ({ lead: "chat", agent: "chat", diff: "changes" })[r] || r
  const TITLE = {
    // the lead hasn't started yet
    lead: () => [S.view.title || "New chat", S.view.project || ""],
    inbox: () => ["Needs you", W.needs() ? `${plural(W.needs(), "thing")} to look at` : "All clear"],
    agents: () => ["Team", plural(S.view.agents.length, "agent")],
    live: () => ["Live", "What every agent is doing right now"],
    usage: () => ["Usage", "What the team has used"],
    changes: () => ["Changes", "Work waiting in worktrees"],
    diff: () => [W.agentById(S.route.id)?.name || "Diff", "Unmerged changes"],
    plan: () => ["Plan", "What the team is working through"],
    activity: () => ["Messages", "Between agents, newest first"],
    history: () => ["History", "Every chat in this project"],
  }
  function header() {
    const r = S.route
    const v = S.view
    const a = W.chatAgent()
    const chat = (r.name === "lead" || r.name === "agent") && a
    const t = chat ? null : (TITLE[r.name] || TITLE.inbox)()
    const up = { agent: "agents", diff: "changes", plan: "lead", activity: "lead", history: "lead", live: "agents", usage: "lead" }[r.name]
    const sub = chat ? (a.lead && v.title && W.stateOf(a).s !== "work" ? v.title : W.doing(a)) : t[1]
    setHTML(
      $("bar"),
      `${up ? `<button class="ib back" type="button" data-go="${up}" aria-label="Back">${icon("back")}</button>` : ""}${chat ? W.badge(a) : ""}` +
        `<div class="titles"><h1>${esc(chat ? (a.lead ? v.title || "Lead" : a.name) : t[0])}</h1><p title="${esc(sub)}">${esc(sub)}</p></div>`,
    )
    const cur = tabOf(r.name)
    const n = { inbox: W.needs(), changes: W.withChanges().length }
    setHTML(
      $("nav"),
      TABS.map(
        ([id, label]) =>
          `<button type="button" data-go="${id}"${cur === id ? ' class="on" aria-current="page"' : ""}>${label}${n[id] ? `<span class="n num${id === "inbox" ? " hot" : ""}">${n[id]}</span>` : ""}</button>`,
      ).join(""),
    )
    setHTML($("roBadge"), lib.readOnlyBadge(v.access, Date.now() + S.skew))
    $("more").setAttribute("aria-expanded", String(S.menu))
  }

  // ── right: what you can do with what's selected ──
  const LEVELS = [
    ["ask", "Ask", "Agents ask before every action"],
    ["normal", "Normal", "Agents ask before anything risky"],
    ["auto", "Auto", "Agents edit and run commands without asking"],
    ["yolo", "YOLO", "Nothing is asked and nothing is sandboxed"],
  ]
  const sect = (title, body, right) => `<section><h2>${title}${right || ""}</h2>${body}</section>`
  const doIt = (ic, label, attr, cls) => `<button type="button" class="do${cls ? ` ${cls}` : ""}" ${attr}>${icon(ic)}<span>${label}</span></button>`
  /** A setting that shows its value and opens the picker to change it. */
  const setting = (label, value, id) =>
    `<button type="button" class="set" data-model="${esc(id)}" aria-haspopup="dialog"><span>${label}</span><b title="${esc(value)}">${esc(value)}</b>${icon("chev")}</button>`
  const settings = (a) => `<div class="sets">${setting("Model", W.modelName(a), a.id)}${setting("Effort", S.efforts[a.id] || "Change", a.id)}</div>`
  const usage = (a) => {
    const pc = a.context != null ? Math.round(a.context * 100) : null
    const eta = a.eta && W.stateOf(a).s === "work" ? W.etaText(a.eta) : ""
    return (
      `<dl class="kv"><dt>Spent</dt><dd class="num">${W.money(a.cost || 0)}</dd>${a.tokens ? `<dt>Tokens</dt><dd class="num">${W.count(a.tokens)}</dd>` : ""}` +
      `${eta ? `<dt>Time left</dt><dd class="num">${eta}</dd>` : ""}${a.role ? `<dt>Role</dt><dd>${esc(a.role)}</dd>` : ""}</dl>` +
      (pc != null
        ? `<div class="gauge${pc >= 90 ? " err" : pc >= 75 ? " warn" : ""}"><span>Context used</span><span class="num">${pc}%</span>${W.bar(a.context, "Context used")}</div>`
        : "")
    )
  }
  function agentPanel(a) {
    const st = W.stateOf(a)
    const ws = a.workspace
    const n = esc(a.name)
    const id = esc(a.id)
    const mergeable = ws?.files.length && ws.mode === "worktree"
    const working = st.s === "work" || st.s === "wait"
    const gone = a.status === "exited"
    const main = working
      ? `<button class="btn wide" type="button" data-int="${id}">${icon("stop")}Interrupt</button>`
      : mergeable
        ? `<button class="btn pri wide" type="button" data-merge="${id}">Merge ${delta(ws.added, ws.removed)}</button>`
        : ""
    return (
      `<section class="me">${W.badge(a, "lg")}<div><b>${n}</b><span>${esc([W.modelName(a), a.label].filter(Boolean).join(", "))}</span></div></section>` +
      `<p class="at ${st.s}">${esc(W.doing(a))}</p>${a.progress != null && st.s === "work" ? W.bar(a.progress, "Progress") : ""}` +
      `<div class="doing">${main}<div class="dos">` +
      (gone ? "" : doIt("msg", "Message", 'data-cmd=""')) +
      (mergeable ? doIt("changes", "Diff", `data-rvopen="${id}"`) + doIt("ask", "Review", `data-run="/review ${n}"`) : "") +
      (mergeable && working ? doIt("merge", "Merge", `data-merge="${id}"`) : "") +
      (gone
        ? ""
        : (ws?.mode === "worktree" ? doIt("fetch", "Sync", `data-run="/sync ${n}"`) : "") +
          doIt("edit", "Rename", `data-form="/rename ${n}"`) +
          (a.status === "ready" ? doIt("wait", "Sleep", `data-sleep="${id}"`) : "") +
          doIt("x", "Stop", `data-kill="${id}"`, "bad")) +
      `</div>${gone ? "" : settings(a)}</div>` +
      (a.todos?.length
        ? sect("To do", W.todoRows(a.todos), `<span class="num faint">${a.todos.filter((t) => t.status === "completed").length} of ${a.todos.length}</span>`)
        : "") +
      (ws?.files.length ? sect("Changed files", W.workspace(a)) : "") +
      sect("Usage", usage(a))
    )
  }
  /** What the run has cost: the figure first, then its pace and where it's heading. */
  function spendBlock(t, f) {
    const m = lib.spending(t.costUsd, f)
    const pace = [f?.spendPerHour > 0 ? `${W.money(f.spendPerHour)} an hour` : "", m.end > m.spent ? `about ${W.money(m.end)} by the end` : ""].filter(Boolean)
    const used = m.used
    return (
      `<div class="spend"><p><b class="num">${W.money(m.spent)}</b>${m.limit ? `<span class="num"> of ${W.money(m.limit)}</span>` : ""}</p>` +
      `${used != null ? W.bar(used, "Budget used", used >= 1 ? "err" : used >= 0.8 ? "warn" : "") : ""}${pace.length ? `<p class="faint num${f?.budgetProjected > 1 ? " minus" : ""}">${esc(pace.join(", "))}</p>` : ""}${m.whole ? `<p class="faint num">${W.money(m.whole)} in the whole run</p>` : ""}</div>`
    )
  }
  function memory() {
    const m = S.mem
    if (!m) return ""
    const key = "mem"
    const unfolded = W.isOpen(key, m.pressure !== "ok")
    const rows = m.agents
      .map(
        (a) =>
          `<li><span class="hl" aria-hidden="true">${W.logoOf(a.name)}</span><b>${esc(a.name)}</b><span class="num faint">${a.rss ? W.mb(a.rss) : ""}</span>${a.sleepable ? `<button class="lk" type="button" data-sleep="${esc(a.id)}">Sleep</button>` : ""}</li>`,
      )
      .join("")
    const left = (m.leftovers || [])
      .map(
        (l) =>
          `<li><b>${esc(l.label)}</b><span class="faint">left by ${esc(l.agent)}</span><button class="lk" type="button" data-loend="${l.pid}">End</button></li>`,
      )
      .join("")
    return (
      `<section><button class="fold-h" type="button" data-toggle="${key}" aria-expanded="${unfolded}"><b>Memory</b><span class="num ${m.pressure === "ok" ? "faint" : "minus"}">${W.mb(m.free)} free</span>${icon("chev", "chev")}</button>` +
      (unfolded
        ? `${m.pressure === "critical" ? '<p class="minus">Too little left: new agents wait until some is free.</p>' : m.pressure === "low" ? '<p class="minus">Running low. Put idle agents to sleep.</p>' : ""}<ul class="mem">${rows}${left}</ul>`
        : "") +
      "</section>"
    )
  }
  const toggleRow = (on, attr, label) =>
    `<button class="sw" type="button" role="switch" aria-checked="${on}" ${attr}><span>${label}</span><i aria-hidden="true"></i></button>`
  function runPanel() {
    const v = S.view
    const lead = v.lead
    const done = v.tasks.filter((t) => t.state === "completed").length
    const lv = LEVELS.find((l) => l[0] === v.autonomy) || LEVELS[1]
    return (
      (lead
        ? `<section class="me">${W.badge(lead, "lg")}<div><b>Lead</b><span>${esc(W.modelName(lead))}</span></div></section><p class="at ${W.stateOf(lead).s}">${esc(W.doing(lead))}</p>`
        : '<h2 class="sheet-t">Run</h2>') +
      `<div class="doing">${lead && ["work", "wait"].includes(W.stateOf(lead).s) ? `<button class="btn wide" type="button" data-int="${esc(lead.id)}">${icon("stop")}Interrupt</button>` : ""}` +
      `<div class="dos phone-only">${doIt("plan", "Plan", 'data-go="plan"')}${doIt("msg", "Messages", 'data-go="activity"')}${doIt("wait", "History", 'data-go="history"')}${doIt("usage", "Usage", 'data-go="usage"')}${doIt("plus", "New agent", 'data-new=""')}${S.projects.length > 1 ? doIt("read", "Other projects", "data-projects") : ""}</div>` +
      `<div class="dos">${doIt("read", "Team notes", 'data-run="/notes"')}${doIt("undo", "Undo merge", 'data-run="/undo"')}${doIt("branch", "Pull request", 'data-form="/pr"')}${doIt("cmd", "Commands", "data-commands")}</div>${lead ? settings(lead) : ""}</div>` +
      sect(
        "When agents ask you",
        `<div class="seg" id="auto" role="radiogroup" aria-label="When agents ask you">${LEVELS.map((l) => `<button type="button" role="radio" aria-checked="${l === lv}" data-mode="${l[0]}" class="${l === lv ? "on" : ""}">${l[1]}</button>`).join("")}</div><p class="faint">${lv[2]}.</p>`,
      ) +
      sect(
        "Spending",
        spendBlock(v.totals, v.forecast),
        '<span class="lks"><button class="lk" type="button" data-go="usage">Details</button><button class="lk" type="button" data-form="/budget">Set a limit</button></span>',
      ) +
      (v.tasks.length ? sect("Plan", W.taskList(v.tasks), `<span class="num faint">${done} of ${v.tasks.length}</span>`) : "") +
      (lead ? sect("Lead", usage(lead)) : "") +
      memory() +
      `<section>${toggleRow(S.verbose, "data-verbose", "Thoughts and full output")}${toggleRow(S.coord, "data-coordsw", "Coordination calls")}${toggleRow(W.notifyOn(), "data-notify", "Notify me when I’m away")}` +
      (W.notifyWhy() ? `<p class="faint why-not" data-notify>${esc(W.notifyWhy())}</p>` : "") +
      (W.canInstall() ? `<button class="do" type="button" data-install>${icon("fetch")}<span>Install Baton as an app</span></button>` : "") +
      `<button class="do" type="button" data-shortcuts>${icon("cmd")}<span>Keyboard shortcuts</span></button>` +
      `<button class="do" type="button" data-devices>${icon("device")}<span>Paired devices</span></button></section>`
    )
  }
  function inspector() {
    const r = S.route
    const a = r.name === "agent" || r.name === "diff" ? W.agentById(r.id) : null
    setHTML($("inspB"), a && !a.lead ? agentPanel(a) : runPanel())
  }
  let memAt = 0
  function pollMemory() {
    if (W.viewOnly || doc.visibilityState !== "visible" || !S.view || S.conn !== "live") return
    // below 1240 px it is a sheet: only while it's open
    if (W.narrow() ? !S.menu : $("insp").offsetParent === null) return
    if (Date.now() - memAt < 9000) return
    memAt = Date.now()
    api("/api/memory").then(
      (m) => {
        S.mem = m
        inspector()
      },
      () => {},
    )
  }
  setInterval(pollMemory, 10_000)
  setTimeout(pollMemory, 1500)

  // ── a phone's tab bar, and the sheet the right side becomes ──
  const PHONE = [
    ["lead", "msg", "Chat"],
    ["agents", "agents", "Team"],
    ["inbox", "inbox", "Needs you"],
    ["changes", "changes", "Changes"],
    ["run", "run", "Run"],
  ]
  /** Built once and updated in place, so a badge keeps its element and can bump. */
  function tabbar() {
    const bar = $("tabbar")
    if (!bar.firstElementChild)
      bar.innerHTML = PHONE.map(
        (x) =>
          `<button type="button" ${x[0] === "run" ? 'data-menu aria-haspopup="dialog"' : `data-go="${x[0]}"`} data-tab="${x[0]}">${icon(x[1])}<span>${x[2]}</span><i class="n num" data-n="0" aria-hidden="true"></i></button>`,
      ).join("")
    const cur = lib.tabFor(S.route.name, S.menu)
    const counts = { inbox: W.needs(), changes: W.withChanges().length }
    for (const x of PHONE) {
      const b = bar.querySelector(`[data-tab="${x[0]}"]`)
      const on = x[0] === cur
      b.classList.toggle("on", on)
      if (x[0] === "run") b.setAttribute("aria-expanded", String(S.menu))
      else if (on) b.setAttribute("aria-current", "page")
      else b.removeAttribute("aria-current")
      const n = counts[x[0]] || 0
      b.setAttribute("aria-label", n ? `${x[2]}, ${n}` : x[2])
      const dot = b.querySelector(".n")
      const was = Number(dot.dataset.n)
      if (was === n) continue
      dot.textContent = n ? String(n) : ""
      dot.dataset.n = String(n)
      dot.classList.toggle("hot", x[0] === "inbox")
      if (n > was) {
        dot.classList.remove("bump")
        void dot.offsetWidth
        dot.classList.add("bump")
      }
    }
  }
  /** Below 1240 px the right side is a sheet over a dimmed page: focus goes in, and back to what opened it. */
  let opener = null
  function menuSheet() {
    const app = $("app")
    const was = app.classList.contains("menu")
    app.classList.toggle("menu", S.menu)
    if (was === S.menu || !W.narrow()) return
    const el = $("insp")
    if (S.menu) {
      pollMemory()
      opener = doc.activeElement
      el.setAttribute("role", "dialog")
      el.setAttribute("aria-modal", "true")
      el.scrollTop = 0
      setTimeout(() => el.querySelector(".close")?.focus({ preventScroll: true }), 60)
    } else {
      el.removeAttribute("role")
      el.removeAttribute("aria-modal")
      if (el.contains(doc.activeElement)) opener?.focus?.({ preventScroll: true })
    }
  }
  function closeMenu() {
    if (!S.menu) return
    S.menu = false
    W.render()
  }
  $("scrim").addEventListener("click", closeMenu)
  // drag the sheet down by its top to close it
  ;(() => {
    const el = $("insp")
    let y0 = -1
    let dy = 0
    let t0 = 0
    el.addEventListener(
      "touchstart",
      (e) => {
        if (!S.menu || !W.phone() || el.scrollTop > 0 || e.touches[0].clientY - el.getBoundingClientRect().top > 64) return
        y0 = e.touches[0].clientY
        dy = 0
        t0 = performance.now()
        el.classList.add("dragging")
      },
      { passive: true },
    )
    el.addEventListener(
      "touchmove",
      (e) => {
        if (y0 < 0) return
        const d = e.touches[0].clientY - y0
        dy = d > 0 ? d : d / 6
        el.style.translate = `0 ${dy}px`
      },
      { passive: true },
    )
    const end = () => {
      if (y0 < 0) return
      y0 = -1
      el.classList.remove("dragging")
      el.style.translate = ""
      if (dy > 90 || (dy > 24 && dy / Math.max(1, performance.now() - t0) > 0.6)) closeMenu()
    }
    el.addEventListener("touchend", end)
    el.addEventListener("touchcancel", end)
  })()
  window.matchMedia("(max-width: 1239px)").addEventListener("change", () => {
    S.menu = false
    if (S.view) W.render()
  })

  Object.assign(W, { drawConn, sidebar, header, inspector, pollMemory, tabbar, menuSheet, closeMenu, LEVELS })
}
