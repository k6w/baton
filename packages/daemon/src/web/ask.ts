// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * What waits for you: an agent's question, an approval, a plan, a spec, work ready to merge, a problem.
 * The one an agent can't go on without sits above the composer wherever you are (`askDock`), one
 * question at a time; the "Needs you" view lists all of them.
 */
export function webAsk(W) {
  const { S, $, doc, esc, icon, store, stamp, plural, isOpen, act, lib } = W

  // ── questions ──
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
  /** One question at a time: its options as rows, a line for your own words, then Next or Send. */
  function questionCard(rid, agentId, questions, who) {
    const busy = S.qsending.has(rid)
    const qi = Math.min(S.qstep[rid] || 0, questions.length - 1)
    const q = questions[qi]
    const d = qdraft(rid, qi)
    const type = q.multiSelect ? "checkbox" : "radio"
    const ids = `data-q="${esc(rid)}" data-qi="${qi}"`
    const opts = q.options
      .map(
        (o, oi) =>
          `<label class="opt"><input type="${type}" name="q-${esc(rid)}-${qi}" ${ids} data-oi="${oi}"${d.picked.indexOf(o.label) >= 0 ? " checked" : ""}><span class="key" aria-hidden="true">${oi + 1}</span>` +
          `<span class="opt-t"><b>${esc(o.label)}</b>${o.description ? `<small>${esc(o.description)}</small>` : ""}${o.preview ? `<pre>${esc(o.preview)}</pre>` : ""}</span><span class="tick" aria-hidden="true">${icon("ok")}</span></label>`,
      )
      .join("")
    const own =
      `<div class="opt own"><input type="${type}" name="q-${esc(rid)}-${qi}" ${ids} data-oi="other"${d.other ? " checked" : ""} aria-label="Answer in your own words"><span class="key" aria-hidden="true">${icon("edit")}</span>` +
      `<input type="text" data-qtext="${esc(rid)}" data-qi="${qi}" value="${esc(d.text)}" placeholder="Or say it in your own words" aria-label="Your own answer to: ${esc(q.question)}" autocomplete="off"><span class="tick" aria-hidden="true">${icon("ok")}</span></div>`
    const last = qi === questions.length - 1
    const steps = questions.length > 1 ? `<span class="faint num">Question ${qi + 1} of ${questions.length}</span>` : ""
    return (
      `<div class="qcard" data-qcard="${esc(rid)}"><fieldset data-qset="${esc(rid)}:${qi}"><legend>${esc(q.question)}</legend>${q.multiSelect ? '<p class="faint">Pick as many as you like.</p>' : ""}<div class="opts">${opts}${own}</div></fieldset>` +
      `<div class="acts">${last ? `<button class="btn pri" type="button" data-qsend="${esc(rid)}" data-qagent="${esc(agentId)}"${busy ? " disabled" : ""}>${questions.length > 1 ? "Send answers" : "Send answer"}</button>` : `<button class="btn pri" type="button" data-qnext="${esc(rid)}">Next</button>`}` +
      (qi ? `<button class="btn" type="button" data-qback="${esc(rid)}">Back</button>` : "") +
      `${steps}<span class="grow"></span><button class="btn quiet" type="button" data-qdecline="${esc(rid)}" data-qagent="${esc(agentId)}"${busy ? " disabled" : ""} aria-label="Don’t answer ${esc(who || "the agent")}">Don’t answer</button></div></div>`
    )
  }
  /** A question in the conversation: where to answer it while it's open, then what you said. */
  function questionLine(it, owner) {
    const name = owner?.lead ? "The lead" : owner?.name || "The agent"
    if (it.open && S.view.attention.some((a) => a.requestId === it.id))
      return `<div class="line wait">${icon("ask")}<span><b>${esc(name)} asks:</b> ${it.questions.map((q) => esc(q.question)).join(" ")}</span></div>`
    const rows = it.questions
      .map((q) => (it.answers?.[q.question] ? `<div><span>${esc(q.question)}</span><b>${esc(it.answers[q.question])}</b></div>` : ""))
      .join("")
    return `<div class="answered">${rows || it.questions.map((q) => `<div><span>${esc(q.question)}</span><b class="faint">Not answered${it.resolved ? ` (${esc(it.resolved)})` : ""}</b></div>`).join("")}</div>`
  }
  const findQuestions = (rid, agentId) =>
    S.view.attention.find((a) => a.requestId === rid)?.questions || (S.feeds[agentId] || []).find((x) => x.id === rid)?.questions || []
  function missing(rid, qi, q) {
    const set = doc.querySelector(`[data-qset="${CSS.escape(`${rid}:${qi}`)}"]`)
    set?.setAttribute("aria-invalid", "true")
    set?.querySelector("input")?.focus()
    W.toast(`Pick an answer to “${q.header || q.question}” first`, "err")
  }
  /** You're done with this question: let go of the field first, a card is never redrawn under an answer being typed. */
  function redraw() {
    const at = doc.activeElement
    if (at?.closest?.("[data-qcard]")) at.blur()
    W.render()
  }
  function step(rid, by) {
    const qs = findQuestions(rid)
    const qi = S.qstep[rid] || 0
    if (by > 0 && qs[qi] && !qanswer(qs[qi], qdraft(rid, qi))) return missing(rid, qi, qs[qi])
    S.qstep[rid] = Math.max(0, Math.min(qs.length - 1, qi + by))
    redraw()
    doc.querySelector(`[data-qcard="${CSS.escape(rid)}"] input`)?.focus({ preventScroll: true })
  }
  function sendAnswers(rid, agentId) {
    const questions = findQuestions(rid, agentId)
    const answers = {}
    for (let qi = 0; qi < questions.length; qi++) {
      const a = qanswer(questions[qi], qdraft(rid, qi))
      if (!a) {
        S.qstep[rid] = qi
        redraw()
        return missing(rid, qi, questions[qi])
      }
      answers[questions[qi].question] = a
    }
    postAnswer(rid, agentId, { answers }, "Answer sent")
  }
  function postAnswer(rid, agentId, body, ok) {
    if (S.qsending.has(rid)) return
    S.qsending.add(rid)
    redraw()
    act("/api/answer", Object.assign({ agentId, requestId: rid }, body), ok).then((r) => {
      // answered: it stays shut until the next update takes the card away
      if (!r) S.qsending.delete(rid)
      W.render()
    })
  }
  function onQuestionInput(t) {
    if (t.dataset.qtext !== undefined) {
      const d = qdraft(t.dataset.qtext, Number(t.dataset.qi))
      d.text = t.value
      // typing your own answer picks it
      const box = t.closest(".opt")?.querySelector("input[data-oi]")
      if (box && t.value.trim() && !box.checked) {
        box.checked = true
        onQuestionInput(box)
      }
      return
    }
    if (t.dataset.q === undefined) return
    const rid = t.dataset.q
    const qi = Number(t.dataset.qi)
    const d = qdraft(rid, qi)
    t.closest("fieldset")?.removeAttribute("aria-invalid")
    const q = findQuestions(rid)[qi]
    const label = t.dataset.oi === "other" ? null : q?.options[Number(t.dataset.oi)]?.label
    const own = t.closest(".opt")?.querySelector("[data-qtext]")
    if (t.type === "radio") {
      d.picked = label ? [label] : []
      d.other = !label
    } else if (!label) d.other = t.checked
    else d.picked = t.checked ? d.picked.filter((l) => l !== label).concat([label]) : d.picked.filter((l) => l !== label)
    if (!label && t.checked && doc.activeElement !== own) own?.focus()
  }

  // ── the list ──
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
  /** What each kind asks of you, said after the agent's name. */
  const ASKS = {
    question: "has a question",
    approval: "asks before it does this",
    plan: "proposes a plan",
    spec: "proposes a spec to build to",
    ready: "is ready to merge",
    failed: "failed",
    conflict: "has a conflict",
    merge: "couldn’t merge",
    budget: "hit the budget",
    stalled: "looks stalled",
    looping: "seems to be going in circles",
    scope: "went outside its files",
    learn: "noticed you corrected it",
    leftovers: "left programs running",
  }
  /** Problems can be put away; approvals and plans can't. A problem that changes comes back. */
  const DISMISSABLE = { failed: 1, stalled: 1, looping: 1, scope: 1, merge: 1, conflict: 1, budget: 1 }
  /** Someone can't go on until you decide. */
  const BLOCKING = { question: 1, approval: 1, plan: 1, spec: 1 }
  // what the problem is, not when it was last touched: a conflict's time moves with every event of the agent
  const dkey = (a) => `${a.kind}:${a.agentId || ""}:${a.title}:${(a.detail || "").slice(0, 120)}`
  const inbox = () => (S.view ? S.view.attention.map((a, i) => ({ a, i })).filter((x) => !S.dismissed.has(dkey(x.a))) : [])
  const needs = () => inbox().filter((x) => x.a.kind !== "ready").length
  function dismiss(list) {
    for (const a of list) S.dismissed.add(dkey(a))
    store.set("dismissed", Array.from(S.dismissed).slice(-500))
    W.render()
  }
  function head(a, right) {
    const ag = a.agentId ? W.agentById(a.agentId) : a.kind === "plan" || a.kind === "spec" ? S.view.lead : null
    return `<header><span class="hl" aria-hidden="true">${ag ? W.logo(ag) : W.MARK}</span><b>${esc(ag ? W.nameOf(ag) : a.agent || "Baton")}</b><span class="did">${esc(ASKS[a.kind] || KIND[a.kind] || a.kind)}</span>${stamp(a.ts)}${right || ""}</header>`
  }
  /** Long details (a command, a stack trace) wrap inside their own well and open further on request. */
  const well = (a, text) => `<div class="well">${W.clamped(`w:${dkey(a).slice(0, 80)}`, `<pre>${esc(text)}</pre>`, W.isLong(text, 360, 7))}</div>`

  const RED = {
    red: ["plus", "The tests fail before any work, as they should"],
    passed: ["minus", "The tests already pass: they test nothing new"],
    suspicious: ["wait-t", "The tests fail, maybe for the wrong reason"],
    skipped: ["faint", "The tests were not run first"],
  }
  function specBody(sp, i) {
    const r = sp.red ? RED[sp.red.status] || RED.skipped : null
    const ext = (p) => (/\.([a-z0-9]+)$/i.exec(p) || [])[1] || ""
    const tests = sp.tests
      .map((t) => {
        const key = `spec-test:${t.path}`
        const unfolded = isOpen(key)
        return (
          `<div class="fold"><button class="fold-h" type="button" data-toggle="${esc(key)}" aria-expanded="${unfolded}">${W.path(t.path)}<span class="faint num">${plural(t.content.split("\n").length, "line")}</span>${icon("chev", "chev")}</button>` +
          `${unfolded ? `<div class="code"><pre tabindex="0"><code>${lib.highlight(t.content, ext(t.path))}</code></pre></div>` : ""}</div>`
        )
      })
      .join("")
    return (
      (r ? `<p class="${r[0]}">${esc(r[1])}${sp.red.note && sp.red.status !== "red" ? `. ${esc(sp.red.note)}` : ""}</p>` : "") +
      `<p class="faint">Done when <code>${esc(sp.command)}</code> passes.</p><div class="md">${W.clamped("spec", W.md(sp.markdown), W.isLong(sp.markdown, 900, 16))}</div>${tests}` +
      `<div class="acts"><button class="btn pri" type="button" data-a="spec-ok" data-i="${i}">Approve the spec</button><button class="btn" type="button" data-a="spec-no" data-i="${i}">Ask for changes</button></div>`
    )
  }

  /** Learn offers whose wording you edited here (offer id → text), sent along when you apply. */
  const learnEdits = new Map()
  /** Choices in a "left running" card, kept across redraws: batchId → { end: Set<pid>, remember: Set<name> }. */
  const LO = {}
  const loState = (id) => (LO[id] = LO[id] || { end: new Set(), remember: new Set() })
  function leftovers(a, i) {
    const st = loState(a.batchId)
    const rows = (a.procs || [])
      .map((p) => {
        const name = p.name.toLowerCase()
        return (
          `<div class="proc"><label><input type="checkbox" data-lo-end="${esc(a.batchId)}" data-pid="${p.pid}"${st.end.has(p.pid) ? " checked" : ""}> <span>End <b>${esc(p.label)}</b> <span class="faint num">${p.pid}</span></span></label>` +
          `<label class="faint"><input type="checkbox" data-lo-rem="${esc(a.batchId)}" data-name="${esc(name)}"${st.remember.has(name) ? " checked" : ""}> <span>Always do this for ${esc(p.name)}</span></label></div>`
        )
      })
      .join("")
    return (
      `<p class="faint">Nothing is ended until you decide.</p>${rows}<div class="acts"><button class="btn pri" type="button" data-lo="apply" data-i="${i}">Apply</button>` +
      `<button class="btn" type="button" data-lo="keep" data-i="${i}">Keep all</button><button class="btn quiet bad" type="button" data-lo="end" data-i="${i}">End all</button></div>`
    )
  }
  function decideLeftovers(a, how) {
    const st = loState(a.batchId)
    const all = (a.procs || []).map((p) => p.pid)
    const end = how === "end" ? all : how === "keep" ? [] : all.filter((p) => st.end.has(p))
    return act("/api/leftovers", { batchId: a.batchId, end, remember: how === "apply" ? Array.from(st.remember) : [] }, (r) =>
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

  /** What one item says and offers, under its header. `docked`: above the composer, where Y and N answer. */
  function body(a, i, docked) {
    const b = (cls, act, label, extra) => `<button class="btn${cls}" type="button" data-a="${esc(act)}" data-i="${i}">${label}${extra || ""}</button>`
    const more = DISMISSABLE[a.kind] ? b(" quiet", "dismiss", "Put away") : ""
    const acts = (h) => (h ? `<div class="acts">${h}</div>` : "")
    if (a.kind === "question" && a.questions) return questionCard(a.requestId, a.agentId, a.questions, a.agent)
    if (a.kind === "spec" && S.view.spec?.status === "proposed") return specBody(S.view.spec, i)
    if (a.kind === "leftovers" && a.batchId) return leftovers(a, i)
    if (a.kind === "approval") {
      const always = (a.options || []).filter((o) => o.kind === "allow_always")
      const what = a.detail || a.title.replace(/^[^:]+:\s*/, "").replace(/^Ran (?=\S)/, "")
      const key = (k) => (docked ? ` <kbd>${k}</kbd>` : "")
      return (
        well(a, what) +
        '<div class="acts yn">' +
        b(" pri", "allow", always.length ? "Allow once" : "Allow", key("Y")) +
        always.map((o) => b("", o.optionId, "Always allow")).join("") +
        '<span class="grow"></span>' +
        b(" quiet", "deny-why", "Deny and say why") +
        b("", "deny", "Deny", key("N")) +
        "</div>"
      )
    }
    if (a.kind === "learn" && a.learn) {
      const src = a.learn.source || {}
      return (
        `<p class="big-t">${esc(learnEdits.get(a.requestId) || a.learn.text)}</p><p class="faint">${esc(src.context || src.kind || "From")}: “${esc(src.quote || "")}”</p>` +
        acts(
          b(a.learn.target === "note" ? " pri" : "", "learn-note", "Keep as a team note") +
            b(a.learn.target === "skill" ? " pri" : "", "learn-skill", esc(a.learn.skill || "Add to the house style")) +
            (a.learn.rule ? b(a.learn.target === "rule" ? " pri" : "", "learn-rule", "Make it a house rule") : "") +
            b(" quiet", "learn-edit", "Reword") +
            b(" quiet", "learn-x", "Not this one"),
        )
      )
    }
    if (a.kind === "plan") {
      const tasks = S.view.tasks.length
        ? `<ol class="steps">${S.view.tasks.map((t) => `<li>${esc(t.title)}${t.owner ? ` <span class="faint">${esc(t.owner)}</span>` : ""}</li>`).join("")}</ol>`
        : ""
      return `${a.detail ? `<div class="md">${W.clamped("plan-d", W.md(a.detail), W.isLong(a.detail, 900, 14))}</div>` : ""}${tasks}${acts(b(" pri", "plan-ok", "Approve the plan") + b("", "plan-no", "Ask for changes"))}`
    }
    if (a.kind === "ready")
      return `<p>${esc(a.title)}</p>${acts(b(" pri", "merge", "Merge") + b("", "diff", "Read the diff") + b(" quiet", "open", "Open the conversation"))}`
    return (
      `${a.title && a.title !== `${a.agent} ${ASKS[a.kind]}` ? `<p>${esc(a.title)}</p>` : ""}${a.detail ? well(a, a.detail) : ""}` +
      acts((a.agentId ? b("", "open", `Open ${esc(a.agent || "the agent")}`) : "") + more)
    )
  }
  function inboxView() {
    const items = inbox()
    const hidden = S.view.attention.length - items.length
    const problems = items.filter((x) => DISMISSABLE[x.a.kind]).length
    const tools =
      `<div class="blk row-end${items.length ? "" : " mid"}">${problems > 1 ? `<button class="btn sm quiet" type="button" data-dismiss-all>Put away ${plural(problems, "problem")}</button>` : ""}` +
      `${hidden ? `<button class="btn sm quiet" type="button" data-restore>Bring back ${plural(hidden, "item")}</button>` : ""}<button class="btn sm quiet" type="button" data-learned>What Baton learned from you</button></div>`
    if (!items.length) return W.empty("Nothing needs you", "Questions, approvals, finished work and problems wait here.").concat([{ k: "tools", h: tools }])
    return items
      .map(({ a, i }) => ({
        k: `a:${a.requestId || a.batchId || (a.kind === "plan" || a.kind === "spec" ? a.kind : dkey(a))}`,
        h: `<article class="need k-${esc(a.kind)}" aria-label="${esc(KIND[a.kind] || a.kind)}: ${esc(a.agent || "Baton")}">${head(a)}${body(a, i)}</article>`,
      }))
      .concat([{ k: "tools", h: tools }])
  }

  /** The decision above the composer: this conversation's own first, then the oldest one. */
  function docked() {
    // in the live view an agent's own pane asks for it
    const list = inbox().filter((x) => BLOCKING[x.a.kind] && !(x.a.agentId && S.route.name === "live" && W.liveHas(x.a.agentId)))
    const id = W.chatAgent()?.id
    return { list, cur: list.find((x) => x.a.agentId === id) || list[0] }
  }
  /** Open in the asker's own conversation and the lead's; one line on every other page, until you open it. */
  const askKey = (a) => a.requestId || a.kind
  const askFolded = (a) => S.askFolds[askKey(a)] ?? !(S.route.name === "lead" || (S.route.name === "agent" && S.route.id === a.agentId))
  function foldAsk() {
    const { cur } = docked()
    if (!cur) return
    S.askFolds[askKey(cur.a)] = !askFolded(cur.a)
    W.render()
    $("ask").querySelector("[data-askfold]")?.focus({ preventScroll: true })
  }
  function askDock() {
    const { list, cur } = docked()
    // somebody watching can't answer: the question is in the conversation and under "Needs you"
    const off = !cur || W.viewOnly || S.view.access || S.route.name === "inbox" || S.route.name === "history" || S.route.name === "diff"
    const box = $("ask")
    // no redraw under an answer that is being typed
    if (!off && box.contains(doc.activeElement) && doc.activeElement.matches("input[type=text]") && box.dataset.for === cur.a.requestId) return
    box.hidden = off
    box.dataset.for = off ? "" : cur.a.requestId || cur.a.kind
    if (off) return W.setHTML(box, "")
    const others = list.length > 1 ? `<button class="lk" type="button" data-go="inbox">${list.length - 1} more</button>` : ""
    const folded = askFolded(cur.a)
    const fold = folded
      ? `<button class="btn sm pri" type="button" data-askfold aria-expanded="false">${cur.a.kind === "question" ? "Answer" : "Decide"}</button>`
      : `<button class="ib" type="button" data-askfold aria-expanded="true" aria-label="Fold">${icon("chev", "chev")}</button>`
    box.classList.toggle("folded", folded)
    W.setHTML(box, head(cur.a, others + fold) + (folded ? "" : `<div class="ask-b">${body(cur.a, cur.i, true)}</div>`))
  }
  function respond(item, decision) {
    act("/api/respond", { agentId: item.agentId, requestId: item.requestId, decision }, decision === "deny" ? "Denied" : "Allowed")
  }

  doc.addEventListener("change", (e) => {
    const d = e.target?.dataset
    if (!d) return
    if (d.loEnd) loState(d.loEnd).end[e.target.checked ? "add" : "delete"](Number(d.pid))
    else if (d.loRem) loState(d.loRem).remember[e.target.checked ? "add" : "delete"](d.name)
    else onQuestionInput(e.target)
  })
  doc.addEventListener("input", (e) => {
    if (e.target?.dataset?.qtext !== undefined) onQuestionInput(e.target)
  })
  doc.addEventListener("keydown", (e) => {
    const card = e.target?.closest?.("[data-qcard]")
    if (!card || e.isComposing) return
    // Enter goes on, like in a form; 1–9 pick an option
    if (e.key === "Enter" && e.target.matches("input")) {
      e.preventDefault()
      card.querySelector("[data-qnext], [data-qsend]")?.click()
    } else if (/^[1-9]$/.test(e.key) && !e.target.matches("[data-qtext]")) card.querySelector(`[data-oi="${Number(e.key) - 1}"]`)?.click()
  })

  /** A click on one of the buttons above. */
  function decide(a, how) {
    const { dialog } = W
    if (how === "open") return W.go("agent", a.agentId)
    if (how === "diff") return W.go("diff", a.agentId)
    if (how === "dismiss") return dismiss([a])
    if (how === "merge") return W.merge(a.agentId)
    if (how === "spec-ok") return act("/api/spec", { approve: true }, "Spec approved")
    if (how === "spec-no")
      return dialog({
        title: "What should change in the spec?",
        input: "",
        label: "For the lead",
        placeholder: "e.g. also cover an empty input; drop the CLI flag",
        ok: "Send to the lead",
        done: (why) => act("/api/spec", { approve: false, notes: why || "changes requested" }, "Sent back to the lead"),
      })
    if (how === "plan-ok") return act("/api/plan", { approve: true }, "Plan approved")
    if (how === "plan-no")
      return dialog({
        title: "What should change in the plan?",
        input: "",
        label: "For the lead (optional)",
        placeholder: "e.g. split the API work into two tasks",
        ok: "Send back",
        done: (why) => act("/api/plan", { approve: false, notes: why || undefined }, "Plan sent back"),
      })
    if (how === "deny-why")
      return dialog({
        title: "Deny, and say why",
        body: "The agent reads your reason. Baton may offer to keep it as a rule.",
        input: "",
        label: "Reason",
        placeholder: "e.g. we use bun, not npm",
        ok: "Deny",
        done: (why) => act("/api/respond", { agentId: a.agentId, requestId: a.requestId, decision: "deny", reason: why || undefined }, "Denied"),
      })
    if (how === "learn-note" || how === "learn-skill" || how === "learn-rule")
      return act("/api/learn/apply", { offerId: a.requestId, target: how.slice(6), text: learnEdits.get(a.requestId) }, (r) => {
        learnEdits.delete(a.requestId)
        return `Kept: ${r.learned.text}${r.warning ? ` (${r.warning})` : ""}`
      })
    if (how === "learn-edit")
      return dialog({
        title: "Reword the rule",
        input: learnEdits.get(a.requestId) || a.learn?.text || "",
        label: "The rule",
        ok: "Save",
        done: (text) => {
          if (text) learnEdits.set(a.requestId, text)
          W.render()
        },
      })
    if (how === "learn-x") return act("/api/learn/dismiss", { offerId: a.requestId }, "Baton won’t offer that again")
    respond(a, how)
  }

  Object.assign(W, {
    questionLine,
    sendAnswers,
    postAnswer,
    qstep: step,
    inbox,
    needs,
    dismiss,
    DISMISSABLE,
    inboxView,
    askBody: body,
    askDock,
    askFolded,
    foldAsk,
    docked,
    respond,
    decide,
    decideLeftovers,
  })
}
