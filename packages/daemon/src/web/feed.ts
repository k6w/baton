// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * A conversation: what an agent said, ran and changed, what others told it, and what your commands
 * answered. Drawn in blocks. A block is built once and kept while its items stay the same, and only a
 * window of a long conversation is in the page: older blocks come in as you scroll up.
 */
export function webFeed(W) {
  const { S, esc, icon, stamp, since, plural, isOpen, delta, path, lib } = W

  // ── text ──
  const unesc = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, e) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e])
  /** Markdown, with each code block under a header: its language and a Copy button. */
  function md(text) {
    return W.mdToHtml(text).replace(
      /<pre(?: data-lang="([^"]*)")?><code>([\s\S]*?)<\/code><\/pre>/g,
      (_m, lang, body) =>
        `<div class="code"><div class="code-h"><span>${lang || "text"}</span><button class="ib" data-copy-pre type="button" aria-label="Copy code" title="Copy">${icon("copy")}</button></div>` +
        `<pre tabindex="0"><code>${lang ? lib.highlight(unesc(body), unesc(lang)) : body}</code></pre></div>`,
    )
  }
  /** Long content shows its beginning, and the rest when you ask for it. */
  function clamped(key, html, long) {
    if (!long) return html
    const unfolded = isOpen(key, S.verbose)
    return `<div class="clamp${unfolded ? " open" : ""}">${html}</div><button class="more" type="button" data-toggle="${esc(key)}" aria-expanded="${unfolded}">${unfolded ? "Show less" : "Show more"}</button>`
  }
  const isLong = (t, chars, lines) => t.length > chars || t.split("\n").length > lines

  // ── tool calls ──
  const TK = { read: "read", edit: "edit", delete: "delete", move: "edit", search: "search", execute: "term", think: "think", fetch: "fetch", other: "tool" }
  const VERB = {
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
    Message: "msg",
    Merge: "merge",
    "Wait for results": "wait",
    "Check inbox": "wait",
  }
  const toolIcon = (t) => VERB[t.verb] || (t.coord ? "agents" : TK[t.tk]) || "tool"
  const running = (t) => t.status === "in_progress" || t.status === "pending"
  function diffBlock(d) {
    const rows = d.lines
      .map(
        (l) =>
          `<div class="${l[0]}"><span class="s" aria-hidden="true">${l[0] === "a" ? "+" : l[0] === "d" ? "−" : ""}</span><span>${esc(l[1]) || " "}</span></div>`,
      )
      .join("")
    return `<div class="diff"><div class="code-h">${path(d.path)}${delta(d.added, d.removed)}</div><div class="diff-l">${rows}</div>${d.more ? `<div class="faint pad">${plural(d.more, "more line")}</div>` : ""}</div>`
  }
  function toolBody(t) {
    const target = t.target || ""
    let h = isLong(target, 90, 1) ? `<div class="code"><pre class="wrap"><code>${esc(target)}</code></pre></div>` : ""
    h += (t.diffs || []).map(diffBlock).join("")
    if (t.output) {
      const lines = t.output.split("\n")
      const key = `full:${t.id}`
      const full = S.verbose || isOpen(key)
      const cut = !full && lines.length > 40
      h +=
        `<div class="code out"><div class="code-h"><span>${t.exit != null ? `<span class="${t.exit === 0 ? "plus" : "minus"}">exit ${esc(t.exit)}</span>` : "output"}</span>` +
        `<button class="ib" type="button" data-copy="${esc(t.id)}" aria-label="Copy output" title="Copy">${icon("copy")}</button></div>` +
        `<pre class="wrap" tabindex="0">${esc(cut ? lines.slice(-40).join("\n") : t.output)}</pre></div>` +
        (cut ? `<button class="more" type="button" data-toggle="${esc(key)}" aria-expanded="false">Show all ${lines.length} lines</button>` : "")
    } else if (!(t.diffs || []).length && t.summary) h += `<p class="faint">${esc(t.summary)}</p>`
    return h || `<p class="faint">${running(t) ? "Still running" : "It printed nothing"}</p>`
  }
  function toolRow(t) {
    const word = t.status === "completed" ? "done" : t.status === "failed" ? "failed" : "running"
    const d = (t.diffs || []).reduce((s, x) => [s[0] + x.added, s[1] + x.removed], [0, 0])
    const sum = d[0] || d[1] ? delta(d[0], d[1]) : t.summary ? `<span class="sum">${esc(t.summary)}</span>` : ""
    const can = !t.coord || t.output
    const unfolded = can && isOpen(`t:${t.id}`, S.verbose)
    return (
      `<div class="tl ${word}"><button class="tl-h" type="button"${can ? ` data-toggle="${esc(`t:${t.id}`)}" aria-expanded="${unfolded}"` : ""}>` +
      `${word === "running" ? '<span class="spin"></span>' : icon(word === "failed" ? "x" : toolIcon(t))}<span class="v">${esc(t.verb)}</span><code>${esc(t.target || "")}</code>${sum}<span class="sr">, ${word}</span></button>` +
      (unfolded ? `<div class="tl-b">${toolBody(t)}</div>` : "") +
      "</div>"
    )
  }
  /** "Read 4 files, ran 2 commands, edited 1 file": a run of tool calls in one line. */
  function toolWords(list) {
    const kinds = [
      [/^Read$/, "read", "file"],
      [/^(Edit|Write|Delete)$/, "changed", "file"],
      [/^(Run|Check)$/, "ran", "command"],
      [/search|find/i, "searched", "time"],
      [/^Fetch$/, "fetched", "page"],
    ]
    const n = new Map()
    for (const t of list) {
      const k = t.coord ? null : kinds.find((x) => x[0].test(t.verb))
      const key = k ? `${k[1]} %${k[2]}` : t.coord ? "%team call" : "%step"
      n.set(key, (n.get(key) || 0) + 1)
    }
    const s = Array.from(n, ([k, c]) => k.replace(/%(.+)/, (_m, w) => plural(c, w))).join(", ")
    return s.charAt(0).toUpperCase() + s.slice(1)
  }
  function toolGroup(run, live) {
    const shown = S.coord ? run : run.filter((t) => !t.coord)
    if (!shown.length) return ""
    if (shown.length === 1) return `<div class="tools">${toolRow(shown[0])}</div>`
    const key = `g:${run[0].id}`
    const failed = shown.filter((t) => t.status === "failed").length
    const cur = live && shown.filter(running).pop()
    const unfolded = isOpen(key, S.verbose)
    return (
      `<div class="tools${unfolded ? " open" : ""}"><button class="tools-h" data-toggle="${esc(key)}" type="button" aria-expanded="${unfolded}">${cur ? '<span class="spin"></span>' : icon("chev", "chev")}` +
      `<span class="v">${esc(toolWords(shown))}</span>${cur && !unfolded ? `<code>${esc(`${cur.verb} ${cur.target || ""}`)}</code>` : ""}${failed ? `<span class="minus">${failed} failed</span>` : ""}</button>` +
      (unfolded ? `<div class="tools-b">${shown.map(toolRow).join("")}</div>` : "") +
      "</div>"
    )
  }

  // ── what agents tell each other ──
  const DID = { ok: "finished", failed: "failed", interrupted: "was interrupted" }
  function handoff(it, to) {
    const h = it.h
    const who = `<span class="hl" aria-hidden="true">${W.logoOf(h.from)}</span><b>${esc(h.from === "baton" ? "Baton" : h.from)}</b>`
    const key = `h:${it.id}`
    const full = it.full
      ? `<button class="more" type="button" data-full="${esc(it.full.msg)}" data-full-result="${esc(it.full.result || "")}" data-full-from="${esc(h.from)}">Open all of it (${esc(it.full.omitted.toLocaleString("en-US"))} more characters)</button>`
      : ""
    // results and requests carry work; messages and Baton's own notes are the background: one line that opens in place
    if (h.kind !== "result" && h.kind !== "request") {
      const unfolded = isOpen(key, S.verbose)
      return (
        `<div class="say${unfolded ? " open" : ""}"><button type="button" class="say-h" data-toggle="${esc(key)}" aria-expanded="${unfolded}">${who}${to ? `<span class="faint">to</span><b>${esc(to)}</b>` : ""}` +
        `<span class="pv">${unfolded ? "" : esc(h.text.replace(/\s+/g, " ").slice(0, 220))}</span>${stamp(it.ts)}</button>${unfolded ? `<div class="md">${md(h.text)}</div>${full}` : ""}</div>`
      )
    }
    const checks = (h.rules && !h.rules.ok ? [{ command: "house rules", ok: false, detail: h.rules.detail }] : [])
      .concat(h.checks || [])
      .map(
        (c) =>
          `<li class="${c.ok ? "ok" : "bad"}">${icon(c.ok ? "ok" : "x")}<code>${esc(c.command)}</code>${c.ok ? "" : `<span class="sum">${esc((c.detail || "").split("\n")[0])}</span>`}</li>`,
      )
      .join("")
    const verb = h.kind === "result" ? DID[h.outcome] || "reported" : `asked ${to || "for work"}`
    return (
      `<section class="ho ${esc(h.outcome || "")}"><header>${who}<span class="did">${esc(verb)}</span>${h.diff ? delta(h.diff.added, h.diff.removed) : ""}${stamp(it.ts)}</header>` +
      (h.text ? `<div class="md">${clamped(key, md(h.text), isLong(h.text, 1400, 22))}</div>` : "") +
      (checks ? `<ul class="checks">${checks}</ul>` : "") +
      full +
      "</section>"
    )
  }

  // ── blocks ──
  /** One item (or a run of tool calls) as HTML. */
  function draw(b, owner, live) {
    const it = b.items[0]
    if (b.sep) return `<div class="sep"><span>${esc(new Date(it.ts).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }))}</span></div>`
    const head = b.head ? `<div class="who"><span class="hl" aria-hidden="true">${W.logo(owner)}</span><b>${esc(W.nameOf(owner))}</b>${stamp(it.ts)}</div>` : ""
    if (it.k === "tool") {
      const h = toolGroup(b.items, live)
      return h && head + h
    }
    if (it.k === "text") {
      if (it.role !== "thought") return `${head}<div class="msg md">${clamped(`m:${it.id}`, md(it.text), isLong(it.text, 2600, 34))}</div>`
      const key = `th:${it.id}`
      const unfolded = isOpen(key, S.verbose)
      return `${head}<div class="thought"><button type="button" data-toggle="${esc(key)}" aria-expanded="${unfolded}">${icon("think")}<span class="pv">${unfolded ? "Thinking" : esc(it.text.split("\n")[0].slice(0, 160))}</span></button>${unfolded ? `<div class="md">${md(it.text)}</div>` : ""}</div>`
    }
    if (it.k === "prompt") {
      const you = !it.from || it.from === (S.me || "web")
      return `<div class="prompt"><div class="bubble">${clamped(`p:${it.id}`, `<div class="pt">${esc(it.text)}</div>`, isLong(it.text, 1200, 14))}</div><div class="ph">${you ? "" : `<b>${esc(it.from)}</b>`}${stamp(it.ts)}</div></div>`
    }
    if (it.k === "handoff") return handoff(it, it.to)
    if (it.k === "ask")
      return `<div class="line">${icon("alert")}<span>Asked to <code>${esc(it.text)}</code>${it.resolved ? `: ${esc(it.resolved)}` : ""}</span></div>`
    if (it.k === "question") return W.questionLine(it, owner)
    if (it.k === "error") return `<div class="line err">${icon("alert")}<div>${clamped(`e:${it.id}`, esc(it.text), isLong(it.text, 700, 10))}</div></div>`
    if (it.k === "note") return `<div class="line note"><span>${esc(it.text)}</span></div>`
    if (it.k === "cmd") return card(it)
    return ""
  }
  /** What a command answered, as a card you can read, copy and put away. */
  function card(c) {
    const body =
      c.state === "running"
        ? '<div class="skel" aria-busy="true"><i></i><i></i></div>'
        : c.state === "failed"
          ? `<p class="minus">${esc(c.out)}</p>`
          : c.out
            ? `<div class="md">${clamped(`c:${c.id}`, md(c.out), isLong(c.out, 2400, 30))}</div>`
            : '<p class="faint">Done. It had nothing to say.</p>'
    return (
      `<section class="cmd ${c.state}" data-card="${c.id}" aria-label="${esc(c.text)}"><header>${c.state === "running" ? '<span class="spin"></span>' : icon(c.state === "failed" ? "x" : "cmd")}<code>${esc(c.text)}</code>` +
      `${c.out ? `<button class="ib" type="button" data-card-copy="${c.id}" aria-label="Copy" title="Copy">${icon("copy")}</button>` : ""}<button class="ib" type="button" data-card-x="${c.id}" aria-label="Put away" title="Put away">${icon("x")}</button></header>${body}</section>`
    )
  }

  /** Items → blocks: tool calls in a row become one, an hour's silence gets a time, an agent's turn gets its name once. */
  function blocksOf(items) {
    const out = []
    let head = true
    let last = 0
    let run = null
    for (const it of items) {
      if (last && it.ts - last > 15 * 60_000) {
        out.push({ k: `s:${it.id}`, items: [it], sep: true })
        head = true
        run = null
      }
      last = it.ts
      if (it.k === "tool") {
        if (run) run.items.push(it)
        else {
          // a run made only of hidden calls draws nothing: it must not use up the agent's name
          run = { k: `r:${it.id}`, items: [it], head }
          out.push(run)
        }
        if (S.coord || !it.coord) head = false
        continue
      }
      run = null
      const own = it.k === "text"
      out.push({ k: `${it.k}:${it.id}`, items: [it], head: own && head })
      head = !own && it.k !== "note" && it.k !== "ask"
    }
    return out
  }
  /** Blocks already drawn, per conversation: key → { items, head, ui, live, h }. */
  const kept = new Map()
  function drawBlock(b, owner, live) {
    const cache = kept.get(owner.id) || kept.set(owner.id, new Map()).get(owner.id)
    const was = cache.get(b.k)
    // its HTML names the agent, which can be renamed
    const name = W.nameOf(owner)
    const same =
      was &&
      was.name === name &&
      was.ui === S.ui &&
      was.live === live &&
      was.head === b.head &&
      was.items.length === b.items.length &&
      was.items.every((x, i) => x === b.items[i])
    if (same) return was.h
    const inner = draw(b, owner, live)
    const h = inner ? `<div class="blk">${inner}</div>` : ""
    cache.set(b.k, { name, items: b.items, head: b.head, ui: S.ui, live, h })
    return h
  }

  const WINDOW = 60
  /** The rows of a conversation to have in the page now. `stick`: you're reading its end. */
  function conversation(owner, stick) {
    const cards = S.cards.filter((c) => c.at === owner.id)
    let items = S.feeds[owner.id] || []
    if (cards.length) items = items.concat(cards).sort((a, b) => a.ts - b.ts)
    const blocks = blocksOf(items)
    S.win[owner.id] = S.win[owner.id] || { from: "", more: 0 }
    const win = S.win[owner.id]
    let from = Math.max(0, blocks.length - WINDOW - win.more)
    if (!stick && win.from) {
      // reading further up: keep the top where it is while new blocks arrive below
      const at = blocks.findIndex((b) => b.k === win.from)
      if (at >= 0) from = Math.min(from, at)
    }
    win.from = blocks[from]?.k || ""
    win.hidden = from
    const live = W.stateOf(owner).s === "work"
    const rows = []
    if (from)
      rows.push({
        k: "earlier",
        h: `<div class="blk earlier"><button class="more" type="button" data-earlier="${esc(owner.id)}">Show earlier (${from})</button></div>`,
      })
    for (let i = from; i < blocks.length; i++) {
      const h = drawBlock(blocks[i], owner, live && i === blocks.length - 1)
      if (h) rows.push({ k: blocks[i].k, h })
    }
    const cache = kept.get(owner.id)
    if (cache && cache.size > blocks.length + 200) kept.delete(owner.id)
    return rows
  }
  /** Scrolled near the top of the window: put older blocks in above, without moving what you're reading. */
  function earlier(id) {
    const win = S.win[id]
    if (!win?.hidden) return
    win.more += WINDOW
    win.from = ""
    const sc = W.$("scroll")
    const tail = sc.scrollHeight - sc.scrollTop
    W.render()
    sc.scrollTop = sc.scrollHeight - tail
  }

  // ── below the conversation: what's on its list, what it's doing, what you said that it hasn't read yet ──
  const todoRows = (todos) =>
    `<ul class="ticks">${todos
      .map((t) => {
        const st = t.status === "completed" ? "done" : t.status === "in_progress" ? "now" : ""
        return `<li class="${st}"><span class="tick" aria-hidden="true">${st === "done" ? icon("ok") : ""}</span><span>${esc(t.content)}</span><span class="sr">, ${st === "done" ? "done" : st === "now" ? "in progress" : "to do"}</span></li>`
      })
      .join("")}</ul>`
  function todoList(todos, key) {
    const done = todos.filter((t) => t.status === "completed").length
    const unfolded = isOpen(key, true)
    return (
      `<section class="todos"><button type="button" class="fold-h" data-toggle="${esc(key)}" aria-expanded="${unfolded}"><b>To do</b><span class="faint num">${done} of ${todos.length}</span>${icon("chev", "chev")}</button>` +
      `${unfolded ? todoRows(todos) : ""}</section>`
    )
  }
  const pendingFor = (a) => (S.view.pending || []).filter((p) => p.agentId === a.id || (a.lead && p.to))
  function pendingBubble(p, owner) {
    const queued = p.mode === "queue"
    const reader = p.to || (owner?.lead ? "the lead" : owner?.name || "the agent")
    return (
      `<div class="prompt pending" data-mode="${queued ? "queue" : "steer"}"><div class="bubble"><div class="pt">${esc(p.text)}</div></div>` +
      `<div class="ph">${icon(queued ? "wait" : "steer")}<span class="why">${esc(queued ? `Waits until ${reader} finishes this turn` : `${reader} reads it at its next step`)}</span>` +
      (p.held
        ? `<button class="dlv-b" type="button" data-qdlv="${esc(p.id)}" aria-haspopup="dialog" aria-label="Queued: change how it’s sent">Queue${icon("down")}</button><button class="lk" type="button" data-edit="${esc(p.id)}">Edit</button><button class="lk" type="button" data-cancel="${esc(p.id)}" aria-label="Cancel queued message: ${esc(p.text.slice(0, 60))}">Cancel</button>`
        : "") +
      "</div></div>"
    )
  }
  function feedView(a, stick) {
    const rows = conversation(a, stick)
    const pend = pendingFor(a).map((p) => ({ k: `p:${p.id}:${p.mode}:${p.order || 0}:${p.text.length}`, h: `<div class="blk">${pendingBubble(p, a)}</div>` }))
    if (!rows.length && !pend.length)
      return a.lead ? W.welcome() : W.empty(`${W.nameOf(a)} hasn’t done anything yet`, "What it reads, runs and changes shows up here as it works.")
    const st = W.stateOf(a)
    if (a.todos?.length && W.narrow()) rows.push({ k: "todos", h: `<div class="blk">${todoList(a.todos, `todo:${a.id}`)}</div>` })
    if (st.s === "work")
      rows.push({
        k: "live",
        h: `<div class="blk live"><span class="spin"></span><span class="pv">${esc(W.doing(a))}</span>${a.turnStartedAt ? since(a.turnStartedAt) : ""}</div>`,
      })
    return rows.concat(pend)
  }

  Object.assign(W, { md, clamped, isLong, handoff, card, todoRows, feedView, earlier, diffBlock, toolIcon })
}
