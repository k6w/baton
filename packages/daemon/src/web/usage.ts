// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * Two pages that read the past: what the team used (by agent, by model, by day) and what was said in earlier
 * chats. One neutral colour for every bar: length says how much, the numbers beside it say it exactly.
 */
export function webUsage(W) {
  const { S, $, doc, esc, api, plural } = W

  // ── usage ──
  const MEASURE = {
    cost: ["Cost", (x) => W.money(Math.max(0, x.cost))],
    tokens: ["Tokens", (x) => W.count(Math.max(0, x.tokens))],
    ms: ["Time", (x) => spell(x.ms)],
  }
  const spell = (ms) =>
    ms < 1000
      ? "0m"
      : ms < 60_000
        ? "<1m"
        : ms < 3_600_000
          ? `${Math.round(ms / 60_000)}m`
          : [`${Math.floor(ms / 3_600_000)}h`, Math.floor((ms % 3_600_000) / 60_000) ? `${Math.floor((ms % 3_600_000) / 60_000)}m` : ""].join(" ").trim()
  const U = { data: null, days: 30, by: "", at: 0, for: "", err: "", busy: false, day: -1, table: false }
  function load() {
    if (W.viewOnly || U.busy) return
    const t = S.view.totals
    // again when the run has used more, at most every 10 s
    const key = `${U.days}|${t.costUsd}|${t.input}|${t.output}|${S.view.title}`
    const wait = 10_000 - (Date.now() - U.at)
    if (U.for === key) return
    if ((U.err || U.data?.days.length === U.days) && wait > 0) {
      clearTimeout(U.timer)
      U.timer = setTimeout(() => S.route.name === "usage" && load(), wait)
      return
    }
    U.busy = true
    U.at = Date.now()
    U.for = key
    const days = U.days
    api(`/api/usage?days=${days}`)
      .then(
        (r) => {
          U.data = r
          U.err = ""
          // agents that report no cost (a subscription): tokens say more than a row of zeros
          if (!U.by) U.by = r.agents.some((a) => a.cost > 0) || r.days.some((d) => d.cost > 0) ? "cost" : "tokens"
        },
        (e) => {
          U.err = e.status === 404 ? "This version of Baton doesn’t count usage for the browser yet." : e.message
          if (e.offline) U.for = ""
        },
      )
      .then(() => {
        U.busy = false
        if (days !== U.days) load()
        W.render()
      })
  }
  const total = (list) => list.reduce((s, x) => ({ cost: s.cost + x.cost, tokens: s.tokens + x.tokens, ms: s.ms + x.ms }), { cost: 0, tokens: 0, ms: 0 })
  const seg = (label, attr, list, cur) =>
    `<div class="seg" role="radiogroup" aria-label="${label}">${list.map(([id, text]) => `<button type="button" role="radio" aria-checked="${id === cur}" data-${attr}="${id}"${id === cur ? ' class="on"' : ""}>${text}</button>`).join("")}</div>`
  /** Who or what, a bar for the measure you picked, and all three numbers. */
  function table(title, head, list, name) {
    const by = U.by
    const max = Math.max(...list.map((x) => x[by]), 0)
    const cell = (x, m) => `<td class="num${m === by ? " by" : ""}" data-m="${m}">${MEASURE[m][1](x)}</td>`
    return (
      `<section class="ug"><table class="ut"><caption>${title}</caption><thead><tr><th scope="col">${head}</th><th scope="col"><span class="sr">Share</span></th>${Object.keys(
        MEASURE,
      )
        .map((m) => `<th scope="col" class="num${m === by ? " by" : ""}" data-m="${m}">${MEASURE[m][0]}</th>`)
        .join("")}</tr></thead><tbody>` +
      list
        .map(
          (x) =>
            `<tr><th scope="row">${name(x)}</th><td class="ub"><i style="width:${max > 0 ? Math.max(x[by] > 0 ? 1 : 0, (Math.max(0, x[by]) / max) * 100).toFixed(1) : 0}%"></i></td>${Object.keys(
              MEASURE,
            )
              .map((m) => cell(x, m))
              .join("")}</tr>`,
        )
        .join("") +
      "</tbody></table></section>"
    )
  }
  const dayName = (day, long) => {
    const [y, m, d] = day.split("-").map(Number)
    return new Date(y, m - 1, d, 12).toLocaleDateString([], long ? { weekday: "short", month: "short", day: "numeric" } : { month: "short", day: "numeric" })
  }
  /** A round number at or above the highest bar, for the top line. */
  function ceil(max, by) {
    if (!(max > 0)) return 1
    if (by === "ms") {
      const h = [5, 10, 15, 30, 60, 120, 180, 240, 360, 480, 720, 1440].map((m) => m * 60_000).find((x) => x >= max)
      return h || Math.ceil(max / 86_400_000) * 86_400_000
    }
    const p = 10 ** Math.floor(Math.log10(max))
    return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((x) => x * p).find((x) => x >= max * 0.999) || max
  }
  const says = (d) => `<b>${MEASURE[U.by][1](d)}</b><span>${esc(dayName(d.day, true))}${d.chats ? `, ${plural(d.chats, "chat")}` : ""}</span>`
  function daily(days) {
    const by = U.by
    const top = ceil(Math.max(...days.map((d) => d[by])), by)
    const sel = U.day >= 0 && U.day < days.length ? U.day : days.length - 1
    const chart =
      `<div class="uc" id="uc" tabindex="0" role="slider" aria-label="Day" aria-valuemin="0" aria-valuemax="${days.length - 1}" aria-valuenow="${sel}" aria-valuetext="${esc(`${dayName(days[sel].day, true)}: ${MEASURE[by][1](days[sel])}`)}">` +
      `<span class="uc-top num">${MEASURE[by][1]({ cost: top, tokens: top, ms: top })}</span><div class="uc-b">${days
        .map(
          (d, i) =>
            `<span data-day="${i}"${i === sel ? ' class="on"' : ""}><i style="height:${((Math.max(0, d[by]) / top) * 100).toFixed(1)}%"${d[by] > 0 ? "" : ' class="z"'}></i></span>`,
        )
        .join(
          "",
        )}</div><div class="uc-x num"><span>${esc(dayName(days[0].day))}</span><span>${esc(dayName(days[Math.floor((days.length - 1) / 2)].day))}</span><span>Today</span></div></div>`
    const rows = days
      .filter((d) => d.cost > 0 || d.tokens > 0 || d.ms > 0)
      .reverse()
      .map(
        (d) =>
          `<tr><th scope="row">${esc(dayName(d.day, true))}</th><td class="num">${d.chats}</td>${Object.keys(MEASURE)
            .map((m) => `<td class="num">${MEASURE[m][1](d)}</td>`)
            .join("")}</tr>`,
      )
      .join("")
    return (
      `<section class="ug"><div class="uc-h"><h2>All chats in this project, by day</h2>${seg(
        "Days",
        "udays",
        [
          ["7", "7 days"],
          ["30", "30 days"],
          ["90", "90 days"],
        ],
        String(U.days),
      )}</div>` +
      `<div class="uc-s"><p class="num" id="ucNow" aria-live="off">${says(days[sel])}</p><p class="num"><b>${MEASURE[by][1](total(days))}</b><span>in ${days.length} days</span></p></div>` +
      (U.table
        ? `<div class="tbl"><table><thead><tr><th scope="col">Day</th><th scope="col" class="num">Chats</th>${Object.keys(MEASURE)
            .map((m) => `<th scope="col" class="num">${MEASURE[m][0]}</th>`)
            .join("")}</tr></thead><tbody>${rows || '<tr><td colspan="5">Nothing in these days</td></tr>'}</tbody></table></div>`
        : chart) +
      `<button class="more" type="button" data-utable>${U.table ? "Show the chart" : "Show as a table"}</button></section>`
    )
  }
  function usageView() {
    load()
    if (W.watching()) return W.empty("Usage isn’t part of this link", "A read-only link shows this run. Its cost so far is beside the team.")
    if (!U.data) return U.err ? W.empty("Usage isn’t available", U.err) : [{ k: "skel", h: '<div class="skel" aria-busy="true"><i></i><i></i><i></i></div>' }]
    const { agents, models, days } = U.data
    const t = total(agents)
    const used = agents.filter((a) => a.cost > 0 || a.tokens > 0 || a.ms > 0)
    const out = [
      {
        k: "u-h",
        h:
          `<div class="uh"><dl><div><dt>This chat</dt><dd>${W.money(t.cost)}</dd></div><div><dt>Tokens</dt><dd>${W.count(t.tokens)}</dd></div><div><dt>Time working</dt><dd>${spell(t.ms)}</dd></div></dl>` +
          `${seg(
            "Compare by",
            "uby",
            Object.keys(MEASURE).map((m) => [m, MEASURE[m][0]]),
            U.by,
          )}</div>`,
      },
    ]
    if (used.length)
      out.push({
        k: "u-a",
        h: table(
          "Agents in this chat",
          "Agent",
          used,
          (a) =>
            `<span class="un">${W.logo(a)}<span><b>${esc(a.lead ? "Lead" : a.name)}</b><small>${esc(a.models.map((m) => W.modelLabel(a.adapter, m)).join(", ") || "Default model")}</small></span></span>`,
        ),
      })
    else out.push({ k: "u-a", h: '<p class="faint">This chat hasn’t used anything yet.</p>' })
    if (models.length > 1)
      out.push({
        k: "u-m",
        h: table(
          "Models in this chat",
          "Model",
          models,
          (m) =>
            `<span class="un">${W.logo(m)}<span><b>${esc(m.model ? W.modelLabel(m.adapter, m.model) : `${W.adapterOf(m)?.name || m.adapter}, default model`)}</b></span></span>`,
        ),
      })
    out.push({ k: "u-d", h: daily(days) })
    return out
  }
  /** A day under the pointer or the arrow keys: its numbers go in the line above the chart. */
  function pickDay(i) {
    const box = $("uc")
    const d = U.data?.days[i]
    if (!box || !d || U.day === i) return
    U.day = i
    for (const el of box.querySelectorAll("[data-day]")) el.classList.toggle("on", Number(el.dataset.day) === i)
    $("ucNow").innerHTML = says(d)
    box.setAttribute("aria-valuenow", String(i))
    box.setAttribute("aria-valuetext", `${dayName(d.day, true)}: ${MEASURE[U.by][1](d)}`)
  }
  for (const on of ["pointermove", "pointerdown"])
    doc.addEventListener(on, (e) => {
      const el = e.target?.closest?.("[data-day]")
      if (el) pickDay(Number(el.dataset.day))
    })
  doc.addEventListener("keydown", (e) => {
    if (e.target?.id !== "uc" || !U.data) return
    const last = U.data.days.length - 1
    const cur = U.day < 0 ? last : U.day
    const to = { ArrowLeft: cur - 1, ArrowDown: cur - 1, ArrowRight: cur + 1, ArrowUp: cur + 1, Home: 0, End: last }[e.key]
    if (to === undefined) return
    e.preventDefault()
    pickDay(Math.max(0, Math.min(last, to)))
  })
  const usageBy = (m) => {
    U.by = m
    W.render()
  }
  const usageDays = (n) => {
    U.days = Number(n)
    U.day = -1
    U.at = 0
    W.render()
  }
  const usageTable = () => {
    U.table = !U.table
    W.render()
  }

  // ── search in what was said ──
  const F = { q: "", res: null, partial: false, err: "", timer: 0 }
  /** A new search; the last answer stays until the next one is here. */
  function findText(q) {
    clearTimeout(F.timer)
    F.q = q
    F.err = ""
    if (q.length < 2 || W.viewOnly) {
      F.res = null
      return
    }
    F.timer = setTimeout(() => {
      api(`/api/search?q=${encodeURIComponent(q)}`).then(
        (r) => {
          if (F.q !== q) return
          Object.assign(F, { res: { q, list: r.results || [] }, partial: !!r.partial })
          W.render()
        },
        (e) => {
          if (F.q !== q) return
          Object.assign(F, { res: { q, list: [] }, partial: false, err: e.message })
          W.render()
        },
      )
    }, 220)
  }
  /** The words you searched for, underlined in a result. */
  function marked(text, q) {
    const words = q
      .split(/\s+/)
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    if (!words.length) return esc(text)
    return text
      .split(new RegExp(`(${words.join("|")})`, "gi"))
      .map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)))
      .join("")
  }
  function foundRows() {
    if (F.q.length < 2) return []
    const busy = F.res?.q !== F.q
    const head = `<h2 class="fh">Said in chats${busy ? '<span class="spin"></span>' : ""}</h2>`
    if (!F.res) return [{ k: "found", h: `<section>${head}</section>` }]
    if (F.err) return [{ k: "found", h: `<section>${head}<p class="faint">${esc(F.err)}</p></section>` }]
    const list = F.res.list
      .map(
        (r) =>
          `<article class="fr"><header><b>${marked(r.title || "Untitled chat", F.res.q)}</b><span class="faint num">${r.current ? "Open now" : esc(new Date(r.startedAt).toLocaleDateString([], { month: "short", day: "numeric" }))}</span></header>` +
          r.matches
            .map(
              (m) =>
                `<button type="button" data-found="${esc(r.runId)}" data-found-agent="${r.current && !m.lead ? esc(m.agentId || "") : ""}"><span class="faint">${m.to ? "To " : ""}${esc(m.lead ? (m.to ? "the lead" : "Lead") : m.agent)}</span><span>${marked(m.text, F.res.q)}</span></button>`,
            )
            .join("") +
          `${r.more ? '<p class="faint">More in this chat</p>' : ""}</article>`,
      )
      .join("")
    // it stopped before the oldest chats: that nobody said it is more than it knows
    const none = busy
      ? ""
      : F.partial
        ? '<p class="faint">Nothing found in the latest chats. Add a word to look further back.</p>'
        : `<p class="faint">Nobody said “${esc(F.res.q)}” in this project’s chats.</p>`
    return [
      {
        k: "found",
        h: `<section${busy ? ' aria-busy="true"' : ""}>${head}${list || none}${F.partial && list ? '<p class="faint">These are the latest chats that match. Add a word to look further back.</p>' : ""}</section>`,
      },
    ]
  }
  /** Open the chat a result is from. */
  function openFound(runId, agentId) {
    const r = (F.res?.list || []).find((x) => x.runId === runId)
    if (r?.current) return agentId && W.agentById(agentId) ? W.go("agent", agentId) : W.go("lead")
    return W.resume(runId)
  }

  Object.assign(W, { usageView, usageBy, usageDays, usageTable, findText, foundRows, openFound })
}
