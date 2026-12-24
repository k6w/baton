// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/** The pages beside the conversation: the team, changes and their diffs, the plan, messages between agents, past chats. */
export function webViews(W) {
  const { S, $, doc, esc, icon, store, stamp, plural, delta, path, api, act, lib } = W
  const empty = (title, body, action) => [
    { k: "empty", h: `<div class="empty"><h2>${esc(title)}</h2><p>${esc(body)}</p>${action ? `<div class="acts">${action}</div>` : ""}</div>` },
  ]

  // ── a new chat: what's here to work with, and where you left off ──
  function welcome() {
    const ready = (S.catalog?.adapters || []).filter((a) => a.installed)
    const past = (S.runs || []).filter((r) => !r.current).slice(0, 3)
    if (!S.runs) loadRuns()
    return [
      {
        k: "welcome",
        h:
          `<div class="hello"><h2>What should the team do?</h2><p>Write it below. The lead splits it up, starts agents in their own worktrees and brings the work back to you.</p>` +
          (ready.length
            ? `<div class="crew">${ready.map((a) => `<button type="button" data-new="${esc(a.id)}">${W.glyph(a.logo || W.logoName(a.id))}<span>${esc(a.name)}</span></button>`).join("")}</div>`
            : "") +
          (past.length ? `<h3>Pick up where you left off</h3><div class="runs">${past.map(runRow).join("")}</div>` : "") +
          "</div>",
      },
    ]
  }

  // ── the team: the lead, and a line down to each agent it leads ──
  function agentRow(a, on) {
    const st = W.stateOf(a)
    const ctx = a.context != null ? Math.round(a.context * 100) : null
    const work = st.s === "work"
    return (
      `<button type="button" class="ag ${st.s}${on ? " on" : ""}"${on ? ' aria-current="page"' : ""} data-agent="${esc(a.id)}" aria-label="${esc(`${W.nameOf(a)}, ${st.word}. ${W.doing(a)}`)}">${W.badge(a)}` +
      `<span class="ag-t"><span class="ag-1"><b>${esc(W.nameOf(a))}</b>${work && a.turnStartedAt ? W.since(a.turnStartedAt) : ""}<span class="num cost">${W.money(a.cost || 0)}</span></span>` +
      `<span class="ag-2">${esc(W.doing(a))}</span>` +
      `<span class="ag-3">${a.progress != null && work ? `${W.bar(a.progress, "Progress")}<span class="num">${Math.round(a.progress * 100)}%</span>` : `<span class="task">${esc(a.lead ? W.modelName(a) : a.label || W.modelName(a))}</span>`}` +
      `${ctx != null ? `<span class="num ctx${ctx >= 90 ? " minus" : ctx >= 75 ? " hi" : ""}" title="${ctx}% of its context window is used">${ctx}% ctx</span>` : ""}</span></span></button>`
    )
  }
  const ORDER = { wait: 0, fail: 1, work: 2, done: 3, idle: 4, off: 5 }
  function tree() {
    const v = S.view
    const cur = W.chatAgent()?.id
    const kids = v.agents.slice().sort((x, y) => ORDER[W.stateOf(x).s] - ORDER[W.stateOf(y).s] || x.name.localeCompare(y.name, undefined, { numeric: true }))
    return (
      (v.lead ? agentRow(v.lead, cur === v.lead.id) : "") +
      (kids.length
        ? `<div class="kids${v.lead ? "" : " alone"}">${kids.map((a) => `<div class="kid ${W.stateOf(a).s}">${agentRow(a, cur === a.id)}</div>`).join("")}</div>`
        : '<p class="faint pad">No agents yet. The lead starts them when there’s work, or add one yourself.</p>')
    )
  }
  const teamActions = () =>
    `<div class="team-acts"><button class="btn" type="button" data-new="">${icon("plus")}New agent</button><button class="btn" type="button" data-newchat>New chat</button><button class="btn" type="button" data-go="history"${S.route.name === "history" ? ' aria-current="page"' : ""}>History</button></div>`
  const teamView = () => [
    { k: "acts", h: teamActions() },
    { k: "live", h: `<button class="btn wide to-live" type="button" data-go="live">${icon("live")}See everyone work</button>` },
    { k: "tree", h: `<div class="tree">${tree()}</div>` },
  ]

  // ── changes ──
  const withChanges = () => (S.view ? S.view.agents.filter((a) => a.workspace?.files.length) : [])
  const CHIP = { merged: "plus", failed: "minus", conflict: "minus", approve: "plus", changes_requested: "minus" }
  const REVIEW = { approve: "Review passed", changes_requested: "Review asks for changes" }
  /** How its merge and its review went, as words. */
  const stateOfWork = (ws) =>
    [
      ws.merge ? `<span class="${CHIP[ws.merge.status] || "faint"}">Merge ${esc(ws.merge.status)}</span>` : "",
      ws.review
        ? `<span class="${CHIP[ws.review.status] || "faint"}">${esc(REVIEW[ws.review.status] || `Review ${ws.review.status.replace("_", " ")}`)}</span>`
        : "",
    ]
      .join(" ")
      .trim()
  function workspace(a, all) {
    const ws = a.workspace
    const files = ws.files.slice(0, all ? 40 : 8)
    const rest = ws.files.length - files.length
    const state = stateOfWork(ws)
    return (
      (state ? `<p class="states">${state}</p>` : "") +
      `<ul class="files">${files.map((f) => `<li>${path(f.path)}${delta(f.added, f.removed)}</li>`).join("")}${rest > 0 ? `<li class="faint">and ${plural(rest, "more file")}</li>` : ""}</ul>` +
      (ws.conflicts.length
        ? `<p class="minus">Touches the same files as ${ws.conflicts.map((c) => `<b>${esc(c.with)}</b> (${esc(c.files.slice(0, 3).join(", "))})`).join(", ")}</p>`
        : "") +
      (ws.merge?.detail ? `<div class="well"><pre>${esc(ws.merge.detail)}</pre></div>` : "")
    )
  }
  function changesView() {
    const list = withChanges()
    if (!list.length) return empty("No unmerged changes", "Each agent works in its own worktree. What it changed waits here until you merge it.")
    return list.map((a) => {
      const ws = a.workspace
      return {
        k: `c:${a.id}`,
        h:
          `<article class="need"><header><span class="hl" aria-hidden="true">${W.logo(a)}</span><b>${esc(a.name)}</b><span class="did">${esc(a.label || "")}</span>${delta(ws.added, ws.removed)}</header>${workspace(a, true)}` +
          (ws.mode === "worktree"
            ? `<div class="acts"><button class="btn pri" type="button" data-merge="${esc(a.id)}">Merge</button><button class="btn" type="button" data-rvopen="${esc(a.id)}">Read the diff${rvCount(a.id)}</button>` +
              `<button class="btn" type="button" data-run="/review ${esc(a.name)}">Ask for a review</button><span class="grow"></span><button class="btn quiet" type="button" data-agent="${esc(a.id)}">Open the conversation</button></div>`
            : "") +
          "</article>",
      }
    })
  }

  // ── diff review: comment on an agent's lines, send them as one message ──
  /** Per agent: its diff, the selected lines, and comments (pending until sent; kept on this device). */
  function rvState(id) {
    if (!S.rv[id]) S.rv[id] = { patch: null, lines: [], hash: "", key: "", loading: false, err: "", sel: null, comments: store.get("review")?.[id] || [] }
    return S.rv[id]
  }
  function rvCount(id) {
    const n = (S.rv[id] ? S.rv[id].comments : store.get("review")?.[id] || []).length
    return n ? ` (${plural(n, "comment")})` : ""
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
          // offline: ask again when the page is back
          if (e.offline) st.key = ""
        },
      )
      .then(() => {
        st.loading = false
        W.render()
      })
  }
  const addressed = (st, c) => !!c.sentTo && !!c.base && st.patch != null && c.base !== st.hash && lib.reviewAddressed(c, st.lines)
  function thread(id, st, c) {
    return (
      `<div class="rv-c">${c.lines.length > 1 ? `<div class="faint">${esc(lib.reviewLocation(c))}</div>` : ""}<div class="rv-t">${esc(c.text)}</div>` +
      `<div class="rv-s"><span>${c.sentTo ? `Sent to ${esc(c.sentTo)}${addressed(st, c) ? ", and the lines changed since" : ""}` : "Not sent yet"}</span><button class="lk" type="button" data-rvr="${esc(c.id)}" data-rvid="${esc(id)}">${c.sentTo ? "Resolve" : "Remove"}</button></div></div>`
    )
  }
  function diffView(id) {
    const a = W.agentById(id)
    const back = `<button class="btn" type="button" data-go="changes">Back to changes</button>`
    if (!a) return empty("That agent is gone", "It finished and was cleaned up.", back)
    const st = rvState(id)
    const ws = a.workspace || { files: [], added: 0, removed: 0 }
    // reload when the agent's worktree changes or its turn ends
    const key = `${a.status}|${ws.added}/${ws.removed}/${(ws.files || []).map((f) => `${f.path}:${f.added}:${f.removed}`).join(",")}`
    if (st.key !== key && !st.loading) {
      st.key = key
      rvLoad(id)
    }
    const pending = st.comments.filter((c) => !c.sentTo).length
    // a share link watches the run but can't read file contents: say so instead of an error
    if (st.patch == null && st.err && W.watching())
      return empty(
        "Diffs aren’t part of this link",
        `A read-only link shows what ${a.name} is doing, not its files. Whoever shared it can read the diff.`,
        back,
      )
    if (st.patch == null && st.err) return empty("The diff didn’t load", st.err, back)
    if (st.patch == null) return [{ k: "rv-l", h: '<div class="skel" aria-busy="true"><i></i><i></i><i></i><span class="sr">Loading the diff</span></div>' }]
    if (!st.lines.length && !st.comments.length) return empty(`${a.name} has no unmerged changes`, "They were merged, or it hasn’t written anything yet.", back)
    // one next step at a time: your comments first, then the merge
    const step = pending ? "" : " pri"
    const went = stateOfWork(ws)
    const state = [went && `${went}.`, st.truncated ? "This diff is long: here is its first part." : ""].filter(Boolean).join(" ")
    const out = [
      {
        k: "rv-h",
        h:
          `<div class="rv-bar"><span class="faint">${state}${state ? " " : ""}${W.watching() ? "" : pending ? `${plural(pending, "comment")} to send.` : "Click a line to comment on it, another one for a range."}</span><div class="rv-do">` +
          (ws.mode === "worktree" && ws.files.length
            ? `<button class="btn sm" type="button" data-run="/review ${esc(a.name)}">Ask for a review</button><button class="btn sm${step}" type="button" data-merge="${esc(id)}">Merge</button>`
            : "") +
          (pending ? `<button class="btn sm pri" type="button" data-rvsend="${esc(id)}">Send to ${esc(a.name)}</button>` : "") +
          "</div></div>",
      },
    ]
    const placed = new Set()
    const sel = st.sel
    const files = []
    st.lines.forEach((l, i) => {
      if (!files.length || files[files.length - 1].path !== l.path) files.push({ path: l.path, rows: [] })
      files[files.length - 1].rows.push(i)
    })
    for (const f of files) {
      const n = (kind) => f.rows.filter((i) => st.lines[i].kind === kind).length
      let h = `<div class="rv-file"><div class="code-h">${path(f.path)}${delta(n("add"), n("del"))}</div><div class="rv-lines">`
      for (const i of f.rows) {
        const l = st.lines[i]
        const on = sel && i >= sel.a && i <= sel.b
        const cls = l.kind === "add" ? "a" : l.kind === "del" ? "d" : "c"
        h += `<div class="rv-l ${cls}${on ? " sel" : ""}" data-rl="${i}" data-rvid="${esc(id)}" role="button" tabindex="0" aria-pressed="${!!on}"><span class="n num">${l.n}</span><span class="s" aria-hidden="true">${cls === "a" ? "+" : cls === "d" ? "−" : ""}</span><span class="t">${esc(l.text) || " "}</span></div>`
        for (const c of st.comments) {
          const q = c.lines[c.lines.length - 1]
          if (placed.has(c.id) || c.path !== l.path || !q || q.kind !== l.kind || q.n !== l.n || q.text !== l.text) continue
          placed.add(c.id)
          h += thread(id, st, c)
        }
        if (sel && i === sel.b)
          h += `<div class="rv-act"><button class="btn sm pri" type="button" data-rvc="${esc(id)}">Comment</button><button class="btn sm" type="button" data-rvx="${esc(id)}">Clear</button></div>`
      }
      out.push({ k: `rv-f:${f.path}`, h: `${h}</div></div>` })
    }
    const loose = st.comments.filter((c) => !placed.has(c.id))
    if (loose.length)
      out.push({
        k: "rv-loose",
        h: `<div class="rv-file"><div class="code-h"><span>Earlier comments, on lines that changed since</span></div>${loose.map((c) => thread(id, st, c)).join("")}</div>`,
      })
    return out
  }
  function rvComment(id) {
    const st = rvState(id)
    const sel = st.sel
    if (!sel) return
    const lines = st.lines.slice(sel.a, sel.b + 1).map((l) => ({ kind: l.kind, n: l.n, text: l.text }))
    const at = st.lines[sel.a].path
    W.dialog({
      title: `Comment on ${esc(lib.reviewLocation({ path: at, lines }).split("/").pop())}`,
      html: `<div class="well"><pre>${esc(lines.map((l) => (l.kind === "add" ? "+ " : l.kind === "del" ? "− " : "  ") + l.text).join("\n"))}</pre></div>`,
      input: "",
      label: "What should change here?",
      ok: "Add comment",
      done: (text) => {
        if (!text) return
        st.comments.push({ id: `rc${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, path: at, lines, text })
        st.sel = null
        rvSave()
        W.render()
      },
    })
  }
  /** Comments on this agent's lines that it hasn't been sent. */
  const unsent = (id) => rvState(id).comments.filter((c) => !c.sentTo).length
  function rvSend(id) {
    const st = rvState(id)
    const a = W.agentById(id)
    const pending = st.comments.filter((c) => !c.sentTo)
    if (!a || !pending.length) return
    W.dialog({
      title: `Send ${plural(pending.length, "comment")} to ${esc(a.name)}`,
      body: "They go as one message: into its current turn if it’s working, otherwise as its next task.",
      label: "Anything to add? (optional)",
      input: "",
      placeholder: "e.g. then run the tests",
      ok: `Send to ${a.name}`,
      done: (note) => {
        const text = `@${a.name}\n${lib.formatReviewBlock(pending, note)}`
        act("/api/submit", { text, delivery: "steer" }, `Sent ${plural(pending.length, "comment")} to ${a.name}`).then((r) => {
          if (!r) return
          for (const c of pending) Object.assign(c, { sentTo: a.name, sentAt: Date.now(), base: st.hash })
          rvSave()
          W.render()
        })
      },
    })
  }
  function rvTap(el) {
    if (W.viewOnly) return
    const st = rvState(el.dataset.rvid)
    st.sel = lib.reviewSelect(st.lines, st.sel, Number(el.dataset.rl))
    W.render()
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
  function rvDrop(id, comment) {
    const st = rvState(id)
    if (comment) st.comments = st.comments.filter((c) => c.id !== comment)
    else st.sel = null
    rvSave()
    W.render()
  }

  // ── the plan: its tasks, and the team's document ──
  const TASK = { completed: "done", working: "now", failed: "bad", rejected: "bad" }
  function taskList(tasks) {
    return `<ul class="ticks">${tasks
      .map((t) => {
        const st = TASK[t.state] || ""
        return (
          `<li class="${st}"><span class="tick" aria-hidden="true">${st === "done" ? icon("ok") : st === "bad" ? icon("x") : ""}</span><span>${esc(t.title)}` +
          `<small>${t.owner ? `<span class="hl" aria-hidden="true">${W.logoOf(t.owner)}</span>${esc(t.owner)}, ` : ""}${esc(t.state)}</small>${t.doneWhen ? `<small>Done when ${esc(t.doneWhen.join("; "))}</small>` : ""}${t.boundaries ? `<small>Leaves alone: ${esc(t.boundaries.join("; "))}</small>` : ""}</span></li>`
        )
      })
      .join("")}</ul>`
  }
  let planLoading = 0
  function loadPlanDoc() {
    const want = S.view.planDoc?.version ?? -1
    if (planLoading === want + 1) return
    planLoading = want + 1
    api("/api/plan-doc")
      .then(
        (d) => {
          S.planDoc = d
          if (S.route.name === "plan") W.render()
        },
        () => {
          S.planDoc = S.planDoc || { version: want, text: "", edits: [] }
        },
      )
      .then(() => {
        planLoading = 0
      })
  }
  function planView() {
    const v = S.view
    const d = S.planDoc
    if (!d || (v.planDoc && d.version !== v.planDoc.version)) loadPlanDoc()
    const out = []
    if (v.tasks.length) {
      const done = v.tasks.filter((t) => t.state === "completed").length
      out.push({
        k: "tasks",
        h: `<section class="need"><header><b>Tasks</b><span class="did num">${done} of ${v.tasks.length} done</span></header>${W.bar(done / v.tasks.length, "Tasks done")}${taskList(v.tasks)}</section>`,
      })
    }
    if (d?.text) {
      const last = (d.edits || []).slice(-1)[0]
      out.push({
        k: `pd:${d.version}`,
        h: `<section class="need"><header><b>The team’s plan</b><span class="did">${last ? `${esc(last.by)} changed ${esc(last.section === "*" ? "all of it" : last.section)}` : ""}</span>${last ? stamp(last.at) : ""}</header><div class="md">${W.md(d.text)}</div></section>`,
      })
    }
    if (!out.length)
      return d
        ? empty("No plan yet", "When the lead splits a task up, its steps and the team’s shared notes show up here.")
        : [{ k: "skel", h: '<div class="skel" aria-busy="true"><i></i><i></i><i></i></div>' }]
    out.push({
      k: "pn",
      h: '<form class="inline-form" data-plan-note><label for="planNote">Add a note every agent sees</label><div><input id="planNote" type="text" class="field" maxlength="1000" autocomplete="off"><button class="btn" type="submit" data-plan-send>Add note</button></div></form>',
    })
    return out
  }
  function sendPlanNote() {
    const el = $("planNote")
    const text = el?.value.trim()
    if (!text) return
    act("/api/plan-doc/note", { text }, "Added to the plan").then((r) => {
      if (!r) return
      el.value = ""
      el.blur()
      if (r.doc) S.planDoc = r.doc
      W.render()
    })
  }

  // ── what agents tell each other, newest first ──
  function activityView() {
    const v = S.view
    if (!v.bus.length) return empty("No messages between agents yet", "What agents tell each other shows up here once the lead hands out work.")
    return v.bus
      .slice(-120)
      .reverse()
      .map((m) => ({ k: `b:${m.id}`, h: `<div class="blk">${W.handoff({ id: m.id, h: m.h, ts: m.ts }, m.to)}</div>` }))
  }

  // ── history ──
  let runsAt = 0
  let runsFor = null
  function loadRuns(force) {
    if (W.viewOnly) return
    const q = S.runq
    if (!force && runsFor === q && Date.now() - runsAt < 15_000) return
    runsFor = q
    runsAt = Date.now()
    api(`/api/runs?limit=60${q ? `&q=${encodeURIComponent(q)}` : ""}`).then(
      (r) => {
        if (q !== S.runq) return
        S.runs = r.runs || []
        S.runsErr = ""
        W.render()
      },
      (e) => {
        S.runs = S.runs || []
        S.runsErr = e.status === 404 ? "This version of Baton can’t list past chats in the browser yet. Use /history in the terminal." : e.message
        W.render()
      },
    )
  }
  function runRow(r) {
    const crew = Array.isArray(r.agents) ? r.agents : []
    const n = Array.isArray(r.agents) ? r.agents.length : r.agents
    const title = r.name || r.title || "Untitled chat"
    return (
      `<div class="run${r.current ? " on" : ""}"><button type="button" class="run-b" data-resume="${esc(r.runId)}"${r.current ? ' aria-current="true"' : ""}><b>${esc(title)}</b>` +
      `<span>${r.current ? "Open now, " : r.unfinished ? "Unfinished, " : ""}${esc(new Date(r.startedAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }))}${n ? `, ${plural(n, "agent")}` : ""}</span></button>` +
      `${
        crew.length
          ? `<span class="crew-s" aria-hidden="true">${crew
              .slice(0, 5)
              .map((a) => W.logo(a))
              .join("")}</span>`
          : ""
      }${r.added || r.removed ? delta(r.added || 0, r.removed || 0) : ""}` +
      `<button class="ib" type="button" data-run-name="${esc(r.runId)}" aria-label="Rename ${esc(title)}" title="Rename">${icon("edit")}</button><button class="ib${r.pinned ? " lit" : ""}" type="button" data-run-pin="${esc(r.runId)}" aria-pressed="${!!r.pinned}" aria-label="${r.pinned ? "Unpin" : "Pin"} ${esc(title)}" title="${r.pinned ? "Unpin" : "Pin to the top"}">${icon("pin")}</button></div>`
    )
  }
  function historyView() {
    loadRuns()
    const head = {
      k: "hs",
      h: '<div class="find"><label class="sr" for="runq">Search past chats</label><input id="runq" class="field" type="search" placeholder="Search titles and what was said" autocomplete="off"><button class="btn" type="button" data-newchat>New chat</button></div>',
    }
    if (!S.runs) return [head, { k: "skel", h: '<div class="skel" aria-busy="true"><i></i><i></i><i></i></div>' }]
    if (S.runsErr) return [head].concat(empty("Past chats aren’t available", S.runsErr))
    const said = W.foundRows()
    if (!S.runs.length)
      return [head].concat(
        S.runq
          ? said.length
            ? said
            : empty(`Nothing matches “${S.runq}”`, "Try a word from the task you gave.")
          : empty("No past chats yet", "Every chat is kept. Open one here to go on with it."),
      )
    const pinned = S.runs.filter((r) => r.pinned)
    const rest = S.runs.filter((r) => !r.pinned)
    return [head, { k: "runs", h: `<div class="runs">${pinned.concat(rest).map(runRow).join("")}</div>` }].concat(said)
  }
  /** Open a past chat, or start an empty one. Agents still at work? Say so, and go ahead only if you want to. */
  function switchRun(path, body, busy, ok) {
    return api(path, body).then(
      (r) => {
        if (r.ok === false) {
          if (!body.force && (r.needsForce || /running|working|busy/i.test(r.error || "")))
            return W.dialog({
              title: /unmerged/i.test(r.error || "") ? "Some work isn’t merged yet" : "Agents are still working",
              body: esc(r.error || busy),
              ok,
              done: () => switchRun(path, Object.assign({ force: true }, body), busy, ok),
            })
          return W.toast(r.error || "That didn’t work", "err")
        }
        S.cards = []
        S.win = {}
        S.runs = null
        runsFor = null
        W.go("lead")
      },
      (e) => W.toast(e.status === 404 ? "This version of Baton can’t do that from the browser yet" : e.message, "err"),
    )
  }
  const newChat = () => switchRun("/api/runs/new", {}, "Starting a new chat stops them.", "Start anyway")
  const resume = (runId) =>
    S.runs?.find((r) => r.runId === runId)?.current ? W.go("lead") : switchRun("/api/runs/resume", { runId }, "Opening another chat stops them.", "Open anyway")
  function editRun(runId, pin) {
    const r = S.runs?.find((x) => x.runId === runId)
    if (!r) return
    const save = (path, body, change) =>
      act(path, body).then((x) => {
        if (!x) return
        Object.assign(r, change)
        W.render()
      })
    if (pin) return save("/api/runs/pin", { runId, pinned: !r.pinned }, { pinned: !r.pinned })
    W.dialog({
      title: "Rename this chat",
      label: "Name",
      input: r.name || r.title || "",
      ok: "Rename",
      done: (name) => name && save("/api/runs/rename", { runId, name }, { name }),
    })
  }
  let typing = 0
  doc.addEventListener("input", (e) => {
    if (e.target.id !== "runq") return
    clearTimeout(typing)
    typing = setTimeout(() => {
      if (S.route.name !== "history") return
      S.runq = e.target.value.trim()
      W.findText(S.runq)
      loadRuns(true)
    }, 180)
  })

  Object.assign(W, { empty, welcome, tree, teamActions, teamView, withChanges, workspace, changesView, diffView, rvState, rvComment, rvSend, rvDrop, unsent })
  /** Leaving the history ends its search: the box is empty when you come back, and the start page lists every chat. */
  function endSearch() {
    clearTimeout(typing)
    if (!S.runq) return
    S.runq = ""
    W.findText("")
    S.runs = null
  }

  Object.assign(W, { endSearch, taskList, planView, sendPlanNote, activityView, historyView, newChat, resume, editRun })
}
