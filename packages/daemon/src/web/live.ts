// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * The live view: every working agent side by side, each with what it is doing right now, its questions, and a
 * line to steer it. The page draws an empty frame once; `liveFill` then updates each pane in place, so a pane
 * you type in, scroll or select text in is never replaced.
 */
export function webLive(W) {
  const { S, $, doc, esc, icon, act } = W
  /** Who has had a pane since you opened the view: whoever finishes stays, with its result, until you leave. */
  let kept = new Set()
  const inWork = (a) => ["work", "wait"].includes(W.stateOf(a).s)
  function crew() {
    const all = W.agentsAll()
    if (S.liveAll) return all.filter((a) => a.status !== "exited")
    for (const a of all) if (inWork(a)) kept.add(a.id)
    // in the order they were started: a pane never changes places while you watch it
    return all.filter((a) => kept.has(a.id))
  }
  const liveView = () => [{ k: "live", h: '<div class="lv"><div class="lv-h" id="liveH"></div><div class="lv-g" id="liveG"></div></div>' }]
  /** Their questions are answered in their panes, not above the page. */
  const liveHas = (id) => S.route.name === "live" && !!id && crew().some((a) => a.id === id)

  // ── what a pane shows of a conversation: its tail, one line per call, the newest output under it ──
  const running = (t) => t.status === "in_progress" || t.status === "pending"
  function line(it, last) {
    if (it.k === "tool") {
      if (it.coord && !S.coord) return ""
      const bad = it.status === "failed"
      const d = (it.diffs || []).reduce((s, x) => [s[0] + x.added, s[1] + x.removed], [0, 0])
      const out = last && it.output ? it.output.trimEnd().split("\n").slice(-8).join("\n") : ""
      return (
        `<div><div class="ll${bad ? " bad" : ""}">${running(it) ? '<span class="spin"></span>' : icon(bad ? "x" : W.toolIcon(it))}<span>${esc(it.verb)}</span><code title="${esc((it.target || "").slice(0, 300))}">${esc((it.target || "").slice(0, 300))}</code>${d[0] || d[1] ? W.delta(d[0], d[1]) : ""}</div>` +
        `${out ? `<pre class="lo">${esc(out)}</pre>` : ""}</div>`
      )
    }
    if (it.k === "text") {
      if (it.role === "thought") return `<p class="lt">${esc(it.text.replace(/\s+/g, " ").slice(-280))}</p>`
      return `<div class="md">${W.md(it.text.length > 1600 ? `…${it.text.slice(-1600)}` : it.text)}</div>`
    }
    if (it.k === "prompt") return `<div class="bubble"><div class="pt">${esc(it.text.slice(0, 600))}</div></div>`
    if (it.k === "handoff")
      return `<div class="ll"><span class="hl" aria-hidden="true">${W.logoOf(it.h.from)}</span><span>${esc(it.h.from === "baton" ? "Baton" : it.h.from)}</span><span class="pv">${esc(it.h.text.replace(/\s+/g, " ").slice(0, 200))}</span></div>`
    if (it.k === "error") return `<div class="line err">${icon("alert")}<div>${esc(it.text.slice(0, 400))}</div></div>`
    if (it.k === "note") return `<p class="lt">${esc(it.text.slice(0, 200))}</p>`
    return ""
  }
  const TAIL = 24
  /** Rows already made, per agent, for as long as its feed is the same one. */
  const made = new Map()
  function tail(a) {
    const feed = S.feeds[a.id] || []
    const was = made.get(a.id)
    if (was?.feed === feed && was.ui === S.ui) return was.rows
    const items = feed.slice(-TAIL)
    const end = items.filter((x) => x.k !== "tool" || S.coord || !x.coord).pop()
    const rows = items.map((it) => ({ k: it.k + it.id, h: line(it, it === end) })).filter((r) => r.h)
    made.set(a.id, { feed, ui: S.ui, rows })
    return rows
  }

  function head(a) {
    const st = W.stateOf(a)
    return (
      `<button type="button" class="lp-h" data-agent="${esc(a.id)}" title="Open the conversation">${W.badge(a)}<span class="lp-t"><b>${esc(W.nameOf(a))}</b><span>${esc(st.s === "work" ? a.label || W.modelName(a) || st.word : W.doing(a))}</span></span>` +
      `${st.s === "work" && a.turnStartedAt ? W.since(a.turnStartedAt) : ""}${icon("chev")}</button>${a.progress != null && st.s === "work" ? W.bar(a.progress, "Progress") : ""}`
    )
  }
  const shell = (a) => ({
    k: a.id,
    h:
      `<article class="lp" data-lp="${esc(a.id)}" aria-label="${esc(W.nameOf(a))}"><div class="lp-top"></div><div class="lp-b" tabindex="0" role="log" aria-live="off" aria-label="What ${esc(W.nameOf(a))} is doing"></div><div class="lp-ask"></div>` +
      `<form class="lp-f" data-lpmsg="${esc(a.id)}" autocomplete="off"><input type="text" class="field" placeholder="Message ${esc(a.lead ? "the lead" : a.name)}" aria-label="Message ${esc(a.lead ? "the lead" : a.name)}" enterkeyhint="send"><button class="ib" type="submit" aria-label="Send" title="Send">${icon("send")}</button></form></article>`,
  })
  const atEnd = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 40
  function pane(el, a) {
    const st = W.stateOf(a).s
    el.dataset.s = st
    W.setHTML(el.querySelector(".lp-top"), head(a))
    const body = el.querySelector(".lp-b")
    // a pane that was just made shows the end; one you scrolled up stays where you are
    const stick = !body.firstElementChild || atEnd(body)
    const rows = tail(a)
    fill(body, rows.length ? rows : [{ k: "none", h: `<p class="lt">${st === "work" ? "Starting" : "Nothing yet"}</p>` }])
    const box = el.querySelector(".lp-ask")
    const asks = W.inbox().filter((x) => x.a.agentId === a.id && ["question", "approval"].includes(x.a.kind))
    const typing = box.contains(doc.activeElement) && doc.activeElement.matches("input[type=text]")
    // never under an answer that is being typed
    if (!typing || !asks.length || box.dataset.for !== asks[0].a.requestId) {
      box.dataset.for = asks.length ? asks[0].a.requestId : ""
      box.hidden = !asks.length
      W.setHTML(
        box,
        asks.length ? W.askBody(asks[0].a, asks[0].i) + (asks.length > 1 ? `<p class="faint">${asks.length - 1} more after this one</p>` : "") : "",
      )
    }
    // while it waits for an answer, that is the way to talk to it
    el.querySelector(".lp-f").hidden = asks.length > 0 || a.status === "exited"
    // a question on its own needs no "Nothing yet" above it
    body.hidden = asks.length > 0 && !rows.length
    return stick ? body : null
  }
  /**
   * Take out what is gone before the others are updated: a row moved up to fill its place would lose its scroll
   * position, the focus and what is selected in it.
   */
  function fill(box, rows, anim) {
    const keys = new Set(rows.map((r) => r.k))
    for (const el of Array.from(box.children)) if (!keys.has(el.getAttribute("data-k"))) el.remove()
    W.patch(box, rows, anim)
  }
  function liveFill() {
    const grid = $("liveG")
    if (!grid) return
    const list = crew()
    const n = W.agentsAll().filter(inWork).length
    const total = W.agentsAll().filter((a) => a.status !== "exited").length
    const pick = (all, label, count) =>
      `<button type="button" role="radio" aria-checked="${!!S.liveAll === all}" data-live="${all ? "all" : ""}"${!!S.liveAll === all ? ' class="on"' : ""}>${label}<span class="faint num">${count}</span></button>`
    W.setHTML($("liveH"), `<div class="seg" role="radiogroup" aria-label="Whose panes">${pick(false, "Working", n)}${pick(true, "Everyone", total)}</div>`)
    grid.style.setProperty("--n", String(list.length === 4 ? 2 : Math.max(1, Math.min(3, list.length))))
    if (!list.length)
      return W.patch(
        grid,
        W.empty(
          "Nobody is working right now",
          "Agents show up here side by side as soon as they start.",
          total ? '<button class="btn" type="button" data-live="all">Show everyone</button>' : "",
        ),
      )
    fill(grid, list.map(shell), true)
    const ends = []
    for (const el of grid.querySelectorAll(".lp")) {
      const a = W.agentById(el.dataset.lp)
      if (a) ends.push(pane(el, a))
    }
    // once all are filled: what one shows can change how high the others are
    for (const body of ends) if (body) body.scrollTop = body.scrollHeight
  }
  function showAll(all) {
    S.liveAll = all
    kept = new Set()
    W.render()
  }
  /** Leaving the view: the next time it starts with who is working then. */
  const liveLeave = () => {
    kept = new Set()
    made.clear()
  }

  doc.addEventListener("submit", (e) => {
    const id = e.target?.dataset?.lpmsg
    if (!id) return
    e.preventDefault()
    const input = e.target.querySelector("input")
    const text = input.value.trim()
    const a = W.agentById(id)
    if (!text || !a || input.readOnly) return
    // it can't be sent twice, and what you wrote stays until Baton has it
    input.readOnly = true
    const working = inWork(a)
    act(
      "/api/submit",
      Object.assign({ text: a.lead ? text : `@${a.name} ${text}` }, working ? { delivery: "steer" } : {}),
      working ? `${W.nameOf(a)} reads it at its next step` : `Sent to ${W.nameOf(a)}`,
    ).then((r) => {
      input.readOnly = false
      if (r) input.value = ""
    })
  })

  Object.assign(W, { liveView, liveFill, liveHas, liveLeave, showAll })
}
