// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/** The box you write in: who it goes to, completion of /commands, @agents and @files, long pastes as chips, what you sent before. */
export function webComposer(W) {
  const { S, $, doc, esc, icon, store, api, lib } = W
  const text = $("text")
  function grow() {
    text.style.height = "auto"
    text.style.height = `${Math.min(text.scrollHeight, 240)}px`
    // the draft outlives a reload and a lost connection
    store.set("draft", text.value)
    // files you picked in it, so one at its start still isn't taken for an agent's name
    store.set(
      "picked",
      Array.from(S.picked).filter((f) => text.value.includes(`@${f}`)),
    )
  }

  /** Who a message goes to: an @name typed first, else who you picked, else whose conversation this is. */
  function recipient() {
    const at = /^@([\w.-]+)/.exec(text.value.trim())
    return (at && W.agentNamed(at[1])) || (S.to !== "all" && W.agentById(S.to)) || W.chatAgent() || S.view?.lead
  }
  const toAll = () => S.to === "all" || /^@all\b/.test(text.value.trim())
  /** Is whoever gets it in the middle of a turn? Then how it gets there is a choice. */
  const working = () => {
    const busy = (a) => a && (a.status === "busy" || a.status === "awaiting_approval")
    return toAll() ? W.agentsAll().some(busy) : busy(recipient())
  }
  /** The bar under what you write: who gets it, on which model, and what the button does. */
  function target() {
    if (!S.view || $("composer").hidden) return
    // words that arrived while the box was away: it couldn't be measured then
    if (unfit) {
      unfit = false
      grow()
    }
    const v = text.value.trim()
    const a = recipient()
    const all = toAll()
    const run = v[0] === "/"
    const name = all ? "Everyone" : a ? W.nameOf(a) : "Lead"
    // nobody yet: the name alone
    const mark = all ? icon("agents") : a ? W.logo(a) : ""
    W.setHTML($("to"), `${mark && `<span class="hl" aria-hidden="true">${mark}</span>`}<span>${esc(name)}</span>${icon("chev", "chev")}`)
    $("to").setAttribute("aria-label", `Goes to ${name}. Change`)
    const model = all ? "" : W.modelName(a)
    $("model").hidden = !model
    W.setHTML($("model"), `${icon("model")}<span>${esc(model)}</span>${icon("chev", "chev")}`)
    $("model").setAttribute("aria-label", `Model: ${model}. Change`)
    const split = !run && working()
    const w = W.way(S.delivery)
    W.setHTML($("send"), run ? "Run" : split ? `${icon(w[2])}${w[1]}` : "Send")
    $("send").title = split ? w[3] : ""
    $("send").disabled = !v && !S.pastes.length
    $("dlv").hidden = !split
    $("sendbox").classList.toggle("split", !!split)
    text.placeholder = a && !a.lead ? `Message ${a.name}` : all ? "Message everyone" : "Give the team a task"
  }

  // ── completion ──
  /** Candidates ranked by fuzzy match against q: [{ c, hits }], best first, ties in input order. */
  const rank = (list, q, key) =>
    list
      .map((c, i) => ({ c, i, m: lib.fuzzyMatch(q, key(c)) }))
      .filter((x) => x.m)
      .sort((x, y) => y.m.score - x.m.score || x.i - y.i)
      .map((x) => ({ c: x.c, hits: x.m.positions }))
  const agentNames = () => W.agentsAll().map((a) => ({ n: a.lead ? "lead" : a.name, a }))
  /** An argument's choices: agents by logo, or the words the command takes. */
  function argChoices(arg, q, before) {
    const row = (label, d, hits, mark) => ({ label, d, hits, mark, insert: `${label} ` })
    if (arg.kind === "agent") return rank(agentNames(), q, (x) => x.n).map((x) => row(x.c.n, W.doing(x.c.a), x.hits, W.logo(x.c.a)))
    if (arg.kind === "adapter")
      return rank(
        (S.catalog?.adapters || []).filter((a) => a.installed),
        q,
        (x) => x.id,
      ).map((x) => row(x.c.id, x.c.name, x.hits, W.glyph(x.c.logo)))
    if (arg.kind === "role") return rank(S.catalog?.roles || [], q, (x) => x.id).map((x) => row(x.c.id, x.c.description, x.hits, icon("agents")))
    if (arg.kind === "choice") return rank(arg.choices || [], q, (x) => x).map((x) => row(x.c, "", x.hits, icon("chev")))
    if (arg.kind === "model") {
      const ad = W.agentNamed(before[0])?.adapter
      return rank((S.catalog?.adapters || []).find((a) => a.id === ad)?.models || [], q, (x) => x.id).map((x) => row(x.c.id, x.c.name, x.hits, icon("run")))
    }
    return []
  }
  function suggestions() {
    const v = text.value.slice(0, text.selectionStart)
    const at = /(^|\s)@([^\s@`]*)$/.exec(v)
    if (at && S.view) {
      const q = at[2]
      const list = []
      // names can't contain "/": a path query only lists files
      if (q.indexOf("/") < 0)
        for (const x of rank([{ n: "all", a: null }].concat(agentNames()), q, (y) => y.n).slice(0, 6))
          list.push({
            label: `@${x.c.n}`,
            d: x.c.a ? W.doing(x.c.a) : "Everyone who is working",
            hits: x.hits.map((h) => h + 1),
            insert: `@${x.c.n} `,
            mark: x.c.a ? W.logo(x.c.a) : icon("agents"),
          })
      if (q.length || !list.length) {
        const got = S.files.get(q)
        if (!got) fetchFiles(q)
        else
          for (const f of got.filter((y) => y.path !== q).slice(0, Math.max(0, 10 - list.length)))
            list.push({ label: `@${f.path}`, d: "", hits: f.hits.map((h) => h + 1), insert: `@${f.path} `, file: f.path, mark: icon("read") })
      }
      return { from: v.length - q.length - 1, list }
    }
    if (/^\/[\w-]*$/.test(v))
      return {
        from: 0,
        list: rank(W.commands(), v.slice(1), (c) => W.slash(c).slice(1))
          .slice(0, 40)
          .map((x) => ({
            label: W.slash(x.c),
            d: x.c.allowed === false ? x.c.why || "Not from the browser" : x.c.description,
            off: x.c.allowed === false,
            hits: x.hits.map((h) => h + 1),
            insert: `${W.slash(x.c)} `,
            mark: icon("cmd"),
          })),
      }
    const cmd = /^(\/[\w-]+)\s+(.*)$/s.exec(v)
    if (cmd) {
      const c = W.commands().find((x) => W.slash(x) === cmd[1])
      const words = cmd[2].split(/\s+/)
      const arg = c?.args?.[words.length - 1]
      const q = words[words.length - 1]
      if (arg)
        return {
          from: v.length - q.length,
          list: argChoices(arg, q, words)
            .filter((x) => x.label !== q)
            .slice(0, 12),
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
          const cur = /(^|\s)@([^\s@`]*)$/.exec(text.value.slice(0, text.selectionStart))
          if (cur && cur[2] === q && doc.activeElement === text) showSuggest()
        },
        () => {},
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
    return Array.from(label, (ch, i) => (on.has(i) ? `<mark>${esc(ch)}</mark>` : esc(ch))).join("")
  }
  function drawSuggest() {
    const box = $("suggest")
    box.hidden = !S.sugg
    text.setAttribute("aria-expanded", String(!!S.sugg))
    if (!S.sugg) return text.removeAttribute("aria-activedescendant")
    box.innerHTML = S.sugg.list
      .map(
        (x, i) =>
          `<div class="sg${i === S.sugg.i ? " on" : ""}${x.off ? " no" : ""}" id="sg-${i}" role="option" aria-selected="${i === S.sugg.i}" data-sg="${i}">${x.mark || ""}<b title="${esc(x.label)}">${marked(x.label, x.hits)}</b><span>${esc(x.d)}</span></div>`,
      )
      .join("")
    text.setAttribute("aria-activedescendant", `sg-${S.sugg.i}`)
    box.querySelector(".sg.on")?.scrollIntoView({ block: "nearest" })
  }
  function accept(i) {
    const s = S.sugg
    if (!s) return
    const pick = s.list[i]
    const head = text.value.slice(0, s.from) + pick.insert
    if (pick.file) S.picked.add(pick.file)
    text.value = head + text.value.slice(text.selectionStart).replace(/^\S*\s?/, "")
    text.setSelectionRange(head.length, head.length)
    grow()
    target()
    text.focus()
    showSuggest()
  }
  $("suggest").addEventListener("mousedown", (e) => {
    const el = e.target.closest("[data-sg]")
    if (!el) return
    e.preventDefault()
    accept(Number(el.dataset.sg))
  })

  // ── long pastes and files: chips beside the text, never in it, so no edit can damage one ──
  function drawPastes() {
    const box = $("pastes")
    box.hidden = !S.pastes.length
    W.setHTML(
      box,
      S.pastes
        .map(
          (p) =>
            `<span title="${esc(p.text.slice(0, 600))}">${icon("read")}<b>${esc(p.label)}</b><button type="button" class="ib" data-unpaste="${p.n}" aria-label="Remove ${esc(p.label)}">${icon("x")}</button></span>`,
        )
        .join(""),
    )
    return store.set("pastes", S.pastes)
  }
  function addPaste(t, name) {
    S.pastes = S.pastes.concat([{ n: ++S.pasteN, text: t, label: name || lib.pasteLabel(S.pasteN, t) }])
    if (!drawPastes()) W.toast("This browser has no room to keep that paste. Send it before you close the page.", "err")
    target()
  }
  text.addEventListener("paste", (e) => {
    const t = e.clipboardData?.getData("text/plain") || ""
    if (!lib.isLongPaste(t)) return
    e.preventDefault()
    // like any paste, it takes the place of what was selected
    text.setRangeText("", text.selectionStart, text.selectionEnd, "end")
    grow()
    addPaste(t)
  })
  $("pastes").addEventListener("click", (e) => {
    const b = e.target.closest("[data-unpaste]")
    if (!b) return
    S.pastes = S.pastes.filter((x) => String(x.n) !== b.dataset.unpaste)
    drawPastes()
    target()
    text.focus()
  })

  text.addEventListener("input", () => {
    grow()
    showSuggest()
    target()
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
    text.setSelectionRange(text.value.length, text.value.length)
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
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.isComposing)) {
        // a command typed out in full runs on Enter instead of completing itself
        const whole = e.key === "Enter" && S.sugg.list[S.sugg.i]?.label === text.value.trim()
        if (!whole) {
          e.preventDefault()
          return accept(S.sugg.i)
        }
      }
      if (e.key === "Escape") {
        S.sugg = null
        e.stopPropagation()
        return drawSuggest()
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
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !(window.matchMedia("(pointer: coarse)").matches && W.phone())) {
      e.preventDefault()
      $("composer").requestSubmit()
    }
    if (e.key === "Escape") text.blur()
  })
  text.addEventListener("focus", () => {
    // on a phone the keyboard takes the bottom of the screen: the composer gets the tab bar's room
    if (W.phone()) doc.body.classList.add("kb")
  })
  text.addEventListener("blur", () => {
    doc.body.classList.remove("kb")
    setTimeout(() => {
      if (doc.activeElement === text) return
      S.sugg = null
      drawSuggest()
    }, 120)
  })
  /** A message that starts with @name goes to that agent: one that starts with a file you picked is for the lead, so those are quoted. */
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
  /** Commands whose last words are free text (a question, a task, notes), and your own ones. */
  const PROSE = ["btw", "ask-all", "askall", "poll", "recipe", "team", "spec", "compact", "deny", "plan", "notes", "memory", "schedule", "after"]
  const takesProse = (t) => {
    const c = W.commands().find((x) => W.slash(x) === t.split(/\s+/)[0])
    return !!c && (c.group === "Custom" || PROSE.includes(W.slash(c).slice(1)))
  }
  /** A message as it was: its text, its pastes (when it had a say in them) and who it was for. */
  function put(m) {
    text.value = m.text
    if (m.pastes) S.pastes = m.pastes
    S.to = m.to && m.to !== W.chatAgent()?.id ? m.to : ""
    drawPastes()
    grow()
    target()
  }
  /** Bring a message back into the box. What is there now makes room and can be brought back the same way: never both in one. */
  function restore(m) {
    if ($("composer").hidden) W.go("lead")
    const now = { text: text.value, pastes: m.pastes ? S.pastes : undefined, to: S.to || W.chatAgent()?.id }
    put(m)
    text.focus()
    if (now.text.trim() || now.pastes?.length) W.toast("What you were writing is set aside.", "", { label: "Restore", run: () => restore(now) })
  }
  $("composer").addEventListener("submit", (e) => {
    e.preventDefault()
    if (W.afterDictation?.(() => $("composer").requestSubmit())) return
    const typed = text.value.trim()
    if (!typed && !S.pastes.length) return
    // a command that takes no prose runs as typed: the pastes stay for the message they're meant for
    const pastes = typed[0] === "/" && !takesProse(typed) ? [] : S.pastes
    const t = lib.withPastes(quoteLeadingFiles(typed), pastes)
    const delivery = working() ? S.delivery : undefined
    const to = toAll() ? "all" : recipient()
    S.sent = S.sent
      .filter((x) => x !== t)
      .concat([t])
      .slice(-50)
    // whole or not at all: half a message must not go out again as if it were all of it
    store.set(
      "sent",
      S.sent.filter((x) => x.length <= 20_000),
    )
    Object.assign(S, { hist: -1, draft: "", pastes: S.pastes.filter((p) => !pastes.includes(p)), to: "", sugg: null })
    text.value = ""
    drawPastes()
    drawSuggest()
    grow()
    target()
    if (t[0] === "/") return W.runCommand(t)
    // plain text is for the lead; anyone else is named first
    const send = t[0] === "@" ? t : to === "all" ? `@all ${t}` : to && !to.lead ? `@${to.name} ${t}` : t
    const here = W.chatAgent()
    api("/api/submit", delivery ? { text: send, delivery } : { text: send }).then(
      (r) => {
        // a message shows up in the conversation by itself: say something only when it went elsewhere
        if (r.output) W.toast(r.output)
        else if (here && to?.id !== here.id) W.toast(`Sent to ${r.routedTo?.length ? r.routedTo.join(", ") : "the lead"}`)
      },
      (err) => {
        // nothing typed is ever lost: back into the box, unless that has something newer or you've gone to another chat
        const failed = { text: typed, pastes, to: to === "all" ? "all" : to?.id }
        if (!text.value && !S.pastes.length && !$("composer").hidden && W.chatAgent()?.id === here?.id) {
          W.toast(err.message, "err")
          return put(failed)
        }
        W.toast(`${err.message} Your message wasn’t sent.`, "err", { label: "Restore", run: () => restore(failed) })
      },
    )
    $("scroll").scrollTop = 1e9
  })
  let unfit = false
  /** Words that were spoken, put at the cursor (or over the selection) with the spaces they need. Never sends. */
  function insert(said) {
    const from = text.selectionStart
    const before = /\S$/.test(text.value.slice(0, from)) ? " " : ""
    const after = /^[^\s,.;:!?)]/.test(text.value.slice(text.selectionEnd)) ? " " : ""
    text.setRangeText(before + said + after, from, text.selectionEnd, "end")
    S.hist = -1
    unfit = $("composer").hidden
    grow()
    target()
    // on a touch screen, focusing would bring up the keyboard over what you just said
    if (!window.matchMedia("(pointer: coarse)").matches) text.focus()
  }
  text.value = store.get("draft") || ""
  S.pastes = (store.get("pastes") || []).filter((p) => typeof p?.text === "string")
  S.pasteN = Math.max(0, ...S.pastes.map((p) => p.n))
  S.picked = new Set(store.get("picked") || [])
  drawPastes()

  Object.assign(W, { grow, target, recipient, addPaste, restore, insert })
}
