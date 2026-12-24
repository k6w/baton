// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * Doing things: commands (typed, picked or behind a button) and the cards they answer with, the
 * "New agent" panel, dialogs, the command menu, and the one click handler that ties buttons to them.
 */
export function webActions(W) {
  const { S, $, doc, esc, icon, store, plural, api, act } = W

  // ── toasts, dialogs ──
  /** A line at the top of the page. With `action` ({ label, run }) it stays until you use or close it. */
  function toast(text, kind, action) {
    const el = doc.createElement("div")
    el.className = `toast${kind ? ` ${kind}` : ""}`
    if (kind === "err") el.setAttribute("role", "alert")
    el.innerHTML = `${icon(kind === "err" ? "alert" : "ok")}<span>${esc(text)}</span>${action ? `<button class="btn sm" type="button" data-act>${esc(action.label)}</button><button class="ib" type="button" data-drop aria-label="Close">${icon("x")}</button>` : ""}`
    if (action) {
      el.classList.add("acting")
      el.addEventListener("click", (e) => {
        if (!e.target.closest("[data-act], [data-drop]")) return
        dropToast(el)
        if (e.target.closest("[data-act]")) action.run()
      })
    }
    const box = $("toasts")
    box.appendChild(el)
    // at most three at once: the oldest makes room
    const live = box.querySelectorAll(".toast:not(.out)")
    if (live.length > 3) dropToast(box.querySelector(".toast:not(.out):not(.acting)") || live[0])
    if (!action) setTimeout(() => dropToast(el), kind === "err" ? 7000 : 3200)
  }
  function dropToast(el) {
    if (!el.isConnected || el.classList.contains("out")) return
    el.classList.add("out")
    setTimeout(() => el.remove(), W.calm() ? 0 : 200)
  }
  const layerOpen = () => !!$("layer").querySelector(".scrim:not(.out)")
  let before = null
  /** Close the dialog or command menu: it fades, then it's removed (at once from the keyboard). */
  function closeLayer(now) {
    const sc = $("layer").querySelector(".scrim:not(.out)")
    if (!sc) return
    if (before?.isConnected) before.focus({ preventScroll: true })
    before = null
    if (now || W.calm()) return sc.remove()
    sc.classList.add("out")
    setTimeout(() => sc.remove(), 180)
  }
  /** Put a panel over the page: Tab stays inside it, Escape and the dimmed page close it (unless `keep`). */
  function layer(html, keep) {
    before = before || doc.activeElement
    $("layer").innerHTML = `<div class="scrim"${keep ? " data-keep" : ""}>${html}</div>`
    const sc = $("layer").firstElementChild
    sc.addEventListener("click", (e) => {
      if ((e.target === sc && !keep) || e.target.closest("[data-x]")) closeLayer()
    })
    sc.addEventListener("keydown", (e) => {
      if (e.key !== "Tab") return
      const all = Array.from(sc.querySelectorAll("button, input, textarea, select, a[href], [tabindex='0']")).filter(
        (x) => !x.disabled && x.offsetParent !== null,
      )
      const end = e.shiftKey ? all[0] : all[all.length - 1]
      if (doc.activeElement !== end) return
      e.preventDefault()
      ;(e.shiftKey ? all[all.length - 1] : all[0])?.focus()
    })
    return sc
  }
  /** Ask one thing: `body` is a sentence, `html` anything under it, `input` a line to fill in. */
  function dialog(o) {
    const sc = layer(
      `<form class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-t"><h2 id="dlg-t">${o.title}</h2>${o.body ? `<p>${o.body}</p>` : ""}${o.html || ""}` +
        (o.input != null
          ? `<label for="dlg-v">${esc(o.label || o.title)}</label><input class="field" id="dlg-v" name="v" autocomplete="off" placeholder="${esc(o.placeholder || "")}" value="${esc(o.input)}">`
          : "") +
        `<div class="acts"><button class="btn ${o.danger ? "danger" : "pri"}" type="submit">${esc(o.ok || "OK")}</button>${o.cancel === false ? "" : `<button class="btn" type="button" data-x>${esc(o.cancel || "Cancel")}</button>`}</div></form>`,
      o.cancel === false && !o.easy,
    )
    const f = sc.querySelector("form")
    f.onsubmit = (e) => {
      e.preventDefault()
      const v = f.v ? f.v.value.trim() : ""
      closeLayer()
      o.done?.(v)
    }
    setTimeout(() => (f.v || f.querySelector("[type=submit]")).focus(), 20)
    return sc
  }
  function copy(text) {
    const done = () => toast("Copied")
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
        toast("Couldn’t copy", "err")
      }
      ta.remove()
    }
  }

  // ── commands ──
  /** What the page knows without asking: used until GET /api/commands answers, or if this Baton doesn't have it. */
  const BUILTIN = [
    ["spawn", "Agents", "Start agents", ["agent:adapter", "how many:text?"]],
    ["kill", "Agents", "Stop an agent; its unmerged work stays", ["agent"]],
    ["interrupt", "Agents", "Interrupt an agent", ["agent"]],
    ["model", "Agents", "Set an agent’s model", ["agent", "model:model"]],
    ["effort", "Agents", "Set how hard an agent thinks", ["agent", "level:choice"]],
    ["rename", "Agents", "Give an agent another name", ["agent", "new name:text"]],
    ["label", "Agents", "Say what an agent is for", ["agent", "label:text"]],
    ["btw", "Agents", "Ask an agent something on the side", ["agent", "question:text"]],
    ["agents", "Agents", "List agents", []],
    ["diff", "Work", "Show what an agent changed", ["agent"]],
    ["review", "Work", "Ask another agent to review", ["agent"]],
    ["merge", "Work", "Merge an agent’s work", ["agent"]],
    ["sync", "Work", "Bring an agent up to date with the project", ["agent"]],
    ["undo", "Work", "Undo the last merge", []],
    ["pr", "Work", "Open a pull request from what was merged", ["title:text?"]],
    ["plan", "Run", "Show the plan", []],
    ["approve", "Run", "Approve the plan", []],
    ["deny", "Run", "Reject the plan", []],
    ["autonomy", "Run", "Set when agents ask you", ["level:choice"]],
    ["budget", "Run", "Show or set the spending limit", ["dollars:text?"]],
    ["notes", "Run", "What the team wrote down about this project", []],
    ["team", "Run", "Start a team", ["name:text"]],
    ["recipe", "Run", "Run a recipe", ["name:text"]],
    ["issue", "Run", "Work on a GitHub issue", ["number:text"]],
    ["new", "Run", "End this chat and start an empty one", []],
  ].map(([name, group, description, args]) => ({
    name: `/${name}`,
    usage: `/${name}`,
    group,
    description,
    allowed: true,
    args: args.map((a) => {
      const [n, kind] = a.replace("?", "").split(":")
      const choices = name === "autonomy" ? ["ask", "normal", "auto", "yolo"] : ["low", "medium", "high", "xhigh", "max"]
      return { name: n, kind: kind || "agent", optional: a.endsWith("?"), ...(kind === "choice" ? { choices } : {}) }
    }),
  }))
  const slash = (c) => (c.name[0] === "/" ? c.name : `/${c.name}`)
  const commands = () => S.commands || BUILTIN
  const commandOf = (text) => {
    const word = text.trim().split(/\s+/)[0]
    return commands().find((c) => slash(c) === word)
  }
  /** While the daemon asks every agent CLI for its models. */
  let catalogComes = null
  function loadCommands() {
    if (W.viewOnly) return
    api("/api/commands").then(
      (r) => {
        if (r.commands?.length) S.commands = r.commands
      },
      () => {},
    )
    api("/api/projects").then(
      (r) => {
        S.projects = r.projects || []
        W.render()
      },
      // not from this device, or an older Baton: no switcher
      () => {},
    )
    loadCatalog()
  }
  /** Ask for the agent CLIs and their models, once at a time: what S.catalog is after that, or null when it failed. */
  function loadCatalog() {
    catalogComes =
      catalogComes ||
      api("/api/catalog").then(
        (r) => {
          S.catalog = r
          catalogComes = null
          W.render()
          return r
        },
        () => {
          catalogComes = null
          return null
        },
      )
    return catalogComes
  }
  let cardN = 0
  /** Where a command's answer goes: the conversation you're in, or the top of the page you're on. */
  const cardPlace = () => W.chatAgent()?.id || S.route.name
  /** Run a slash command and show its answer as a card. Some have a place of their own in the page. */
  function runCommand(text, sure) {
    const t = text.trim()
    const word = t.split(/\s+/)[0]
    if (t === "/spawn") return newAgent()
    if (t === "/model") return W.pickModel()
    if (t === "/new") return W.newChat()
    if (t === "/history" || t === "/resume" || t === "/sessions") return W.go("history")
    const c = commandOf(t)
    if (c && c.allowed === false) return toast(c.why || `${word} isn’t available in the browser`, "err")
    if (c?.confirm && !sure)
      return dialog({
        title: esc(c.confirm),
        body: `This runs <code>${esc(t)}</code>.`,
        ok: c.description.length < 24 ? c.description : "Run it",
        done: () => runCommand(t, true),
      })
    const card = { k: "cmd", id: `c${++cardN}`, at: cardPlace(), text: t, state: "running", out: "", ts: W.now() }
    const put = (change) => {
      S.cards = S.cards.map((x) => (x.id === card.id ? Object.assign({}, x, change) : x))
      W.render()
    }
    S.cards = S.cards.concat([card]).slice(-40)
    W.render(true)
    // a long answer starts at its beginning, not at its end
    const show = () =>
      requestAnimationFrame(() => {
        const el = doc.querySelector(`[data-card="${card.id}"]`)
        if (el) el.scrollIntoView({ block: el.offsetHeight > $("scroll").clientHeight - 24 ? "start" : "nearest" })
      })
    const ok = (r) => {
      put({ state: r.ok === false ? "failed" : "done", out: r.ok === false ? r.error || r.output || "It failed." : r.output || "" })
      show()
    }
    const bad = (e) => put({ state: "failed", out: e.message })
    // an older Baton takes commands where it takes messages
    return api("/api/command", { text: t }).then(ok, (e) => (e.status === 404 ? api("/api/submit", { text: t }).then(ok, bad) : bad(e)))
  }

  // ── forms ──
  /** One choice out of a few, as pills: `list` is [{ id, label, html?, off? }]. */
  const pills = (name, list, cur, cls) =>
    `<div class="pills${cls ? ` ${cls}` : ""}">${list.map((x) => `<label title="${esc(x.off || "")}"><input type="radio" name="${name}" value="${esc(x.id)}"${x.id === cur ? " checked" : ""}${x.off ? " disabled" : ""}><span>${x.html || ""}<b>${esc(x.label)}</b>${x.small ? `<small>${esc(x.small)}</small>` : ""}</span></label>`).join("")}</div>`
  const adapterOf = (a) =>
    (S.catalog?.adapters || []).find((x) => x.id === a?.adapter) ||
    (S.catalog?.adapters || []).find((x) => W.logoName(x.id) === W.logoName(a?.adapter === "mock" ? a.name : a?.adapter))
  const modelPills = (ad, cur) =>
    pills(
      "model",
      [{ id: "", label: "Default" }].concat(
        (ad?.models || [])
          .filter((m) => m.id !== "default")
          .slice(0, 12)
          .map((m) => ({ id: m.id, label: m.name || m.id })),
      ),
      cur || "",
    )
  /** Fill in a command's blanks: one field per argument, agents by logo. `/model claude-1` comes with the agent filled in. */
  function commandForm(text) {
    const words = text.trim().split(/\s+/)
    const c = commandOf(text)
    if (!c) return prefill(`${text.trim()} `)
    if (!c.args?.length) return runCommand(text)
    if (words[0] === "/spawn" && !words[1]) return newAgent()
    if (words[0] === "/model") return W.pickModel(W.agentNamed(words[1])?.id)
    const given = words.slice(1)
    const field = (a, i) => {
      const name = `a${i}`
      const cur = given[i] || ""
      const label = `${a.name.charAt(0).toUpperCase()}${a.name.slice(1)}${a.optional ? " (optional)" : ""}`
      let list = null
      if (a.kind === "agent")
        list = W.agentsAll()
          .filter((x) => x.status !== "exited")
          .map((x) => ({ id: x.lead ? "lead" : x.name, label: W.nameOf(x), html: W.logo(x) }))
      else if (a.kind === "adapter" && S.catalog)
        list = S.catalog.adapters.filter((x) => x.installed).map((x) => ({ id: x.id, label: x.name, html: W.glyph(x.logo) }))
      else if (a.kind === "role" && S.catalog) list = S.catalog.roles.map((x) => ({ id: x.id, label: x.name }))
      else if (a.kind === "choice") {
        const ad = c.name.endsWith("effort") ? adapterOf(W.agentNamed(given[0])) : null
        list = (ad?.efforts || a.choices || []).map((x) => ({ id: x, label: x.charAt(0).toUpperCase() + x.slice(1) }))
      } else if (a.kind === "model") {
        const models = adapterOf(W.agentNamed(given[0]))?.models || []
        if (models.length) list = models.slice(0, 12).map((m) => ({ id: m.id, label: m.name || m.id }))
      }
      if (list?.length)
        return `<fieldset><legend>${esc(label)}</legend>${pills(name, list, cur)}${a.kind === "model" ? `<input class="field" name="${name}x" placeholder="Or another model’s id" aria-label="Another model’s id" autocomplete="off">` : ""}</fieldset>`
      return `<label for="f-${name}">${esc(label)}</label><input class="field" id="f-${name}" name="${name}" value="${esc(cur)}" autocomplete="off"${a.optional ? "" : " required"}>`
    }
    const sc = layer(
      `<form class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlg-t"><h2 id="dlg-t">${esc(c.description)}</h2>${c.args.map(field).join("")}` +
        `<div class="acts"><button class="btn pri" type="submit">${esc(c.description.length < 26 ? c.description : "Run it")}</button><button class="btn" type="button" data-x>Cancel</button></div></form>`,
    )
    const f = sc.querySelector("form")
    f.onsubmit = (e) => {
      e.preventDefault()
      const data = new FormData(f)
      const vals = c.args.map((_a, i) => String(data.get(`a${i}x`) || data.get(`a${i}`) || "").trim())
      const lack = c.args.findIndex((a, i) => !a.optional && !vals[i])
      if (lack >= 0) return toast(`Pick ${c.args[lack].name === "agent" ? "an agent" : `the ${c.args[lack].name}`} first`, "err")
      closeLayer()
      runCommand([slash(c)].concat(vals.filter(Boolean)).join(" "))
    }
    const at = Array.from(f.querySelectorAll("fieldset, .field")).find((x) => !x.querySelector?.(":checked") && !x.value)
    setTimeout(() => (at?.matches("input") ? at : at?.querySelector("input") || f.querySelector("[type=submit]")).focus(), 20)
  }
  /** Start agents: who, in which role, on which model, how many, and what they do first. */
  function newAgent(pick) {
    if (!S.catalog?.adapters?.length) {
      // which CLIs are here is the daemon's to say: wait for it, never guess
      const wait = layer(
        `<div class="dlg spawn" role="dialog" aria-modal="true" aria-labelledby="dlg-t"><div class="dlg-h"><h2 id="dlg-t">New agent</h2><button class="ib" type="button" data-x aria-label="Close">${icon("x")}</button></div><div id="sp-wait" aria-live="polite"><p>Looking for the agents on this computer.</p><div class="skel" aria-busy="true"><i></i><i></i><i></i></div></div></div>`,
      )
      wait.querySelector("[data-x]").focus({ preventScroll: true })
      return loadCatalog().then((r) => {
        if (!wait.isConnected || wait.classList.contains("out")) return
        if (r?.adapters?.length) return newAgent(pick)
        $("sp-wait").innerHTML =
          `<p>Baton couldn’t list the agents on this computer.</p><div class="acts"><button class="btn pri" type="button" data-new="${esc(pick || "")}">Try again</button></div>`
      })
    }
    const { adapters, roles } = S.catalog
    const list = adapters.slice().sort((a, b) => Number(b.installed) - Number(a.installed))
    // the ones you can start; the others are a click away
    const rest = list.filter((a) => !a.installed).length
    const st = { id: pick || list.find((a) => a.installed)?.id || "", n: 1 }
    const sc = layer(
      `<form class="dlg spawn" role="dialog" aria-modal="true" aria-labelledby="dlg-t"><div class="dlg-h"><h2 id="dlg-t">New agent</h2><button class="ib" type="button" data-x aria-label="Close">${icon("x")}</button></div>` +
        `<fieldset><legend>Agent</legend>${pills(
          "adapter",
          list.map((a) => ({
            id: a.id,
            label: a.name,
            html: a.id === "baton" ? W.MARK.replace("<svg ", '<svg class="logo" ') : W.glyph(a.logo || W.logoName(a.id)),
            off: a.installed ? "" : `${a.name} isn’t installed`,
            small: a.installed ? "" : "not installed",
          })),
          st.id,
          rest && rest < list.length ? "logos few" : "logos",
        )}${rest && rest < list.length ? `<button class="more" type="button" data-allagents>Show ${rest} more that ${rest === 1 ? "isn’t" : "aren’t"} installed</button>` : ""}</fieldset>` +
        '<label for="sp-task">First task</label><textarea class="field" id="sp-task" name="task" rows="3" placeholder="What should it do first? Leave empty to have it wait."></textarea>' +
        (roles.length
          ? `<fieldset><legend>Role</legend>${pills("role", [{ id: "", label: "None" }].concat(roles.map((r) => ({ id: r.id, label: r.name.charAt(0).toUpperCase() + r.name.slice(1) }))), "")}<p class="faint" id="sp-role"></p></fieldset>`
          : "") +
        '<div id="sp-more"></div><div class="acts"><div class="stepper" role="group" aria-label="How many"><button type="button" data-n="-1" aria-label="One fewer">−</button><output id="sp-n" class="num">1</output><button type="button" data-n="1" aria-label="One more">+</button></div>' +
        '<button class="btn pri" type="submit" id="sp-go"></button></div></form>',
    )
    const f = sc.querySelector("form")
    const cur = () => adapters.find((a) => a.id === st.id)
    const drawMore = () => {
      const a = cur()
      $("sp-more").innerHTML =
        (a?.models?.length ? `<fieldset><legend>Model</legend>${modelPills(a)}</fieldset>` : "") +
        (a?.efforts?.length
          ? `<fieldset><legend>Effort</legend>${pills("effort", [{ id: "", label: "Default" }].concat(a.efforts.map((x) => ({ id: x, label: x.charAt(0).toUpperCase() + x.slice(1) }))), "")}</fieldset>`
          : "")
    }
    const drawGo = () => {
      $("sp-n").textContent = String(st.n)
      $("sp-go").textContent = st.n > 1 ? `Start ${st.n} agents` : "Start agent"
    }
    drawMore()
    drawGo()
    f.addEventListener("change", (e) => {
      if (e.target.name === "adapter") {
        st.id = e.target.value
        drawMore()
      }
      if (e.target.name === "role") $("sp-role").textContent = roles.find((r) => r.id === e.target.value)?.description || ""
    })
    f.addEventListener("click", (e) => {
      const all = e.target.closest("[data-allagents]")
      if (all) {
        f.querySelector(".few").classList.remove("few")
        return all.remove()
      }
      const b = e.target.closest("[data-n]")
      if (!b) return
      st.n = Math.max(1, Math.min(10, st.n + Number(b.dataset.n)))
      drawGo()
    })
    f.onsubmit = (e) => {
      e.preventDefault()
      const d = new FormData(f)
      const v = (k) => String(d.get(k) || "").trim() || undefined
      if (!st.id) return toast("Pick an agent first", "err")
      const go = $("sp-go")
      go.disabled = true
      go.textContent = "Starting…"
      const body = { adapter: st.id, role: v("role"), model: v("model"), effort: v("effort"), count: st.n, task: v("task") }
      const done = (r) => {
        closeLayer()
        const names = (r.agents || []).map((a) => a.name)
        toast(names.length ? `Started ${names.join(", ")}` : `Starting ${plural(st.n, "agent")}`)
      }
      const fail = (err) => {
        toast(err.message, "err")
        go.disabled = false
        drawGo()
      }
      api("/api/spawn", body).then(
        (r) => (r.ok === false ? fail(new Error(r.error || "It didn’t start")) : done(r)),
        // an older Baton starts agents with the command
        (err) => (err.status === 404 ? api("/api/submit", { text: `/spawn ${st.id} ${st.n}${body.task ? ` ${body.task}` : ""}` }).then(done, fail) : fail(err)),
      )
    }
    if (!W.phone()) setTimeout(() => $("sp-task")?.focus({ preventScroll: true }), 20)
  }
  /** Into the message box, in the conversation it belongs to when the page you're on isn't one. */
  function prefill(t) {
    const draft = { text: $("text").value, to: S.to || W.chatAgent()?.id }
    S.menu = false
    if ($("composer").hidden) S.route.name === "diff" ? W.go("agent", S.route.id) : ON.go("chat")
    const was = $("text").value.trim()
    if (t) {
      // a draft that has to make room is kept with what you sent before
      if (was && was !== t.trim()) {
        S.sent = S.sent.concat([was]).slice(-50)
        S.hist = -1
        toast("Your draft is set aside.", "", { label: "Restore", run: () => W.restore(draft) })
      }
      $("text").value = t
    }
    W.menuSheet()
    W.target()
    W.grow()
    $("text").focus()
  }

  // ── the keyboard: one list for the keys, the command menu and the sheet that shows them ──
  const PAGES = [
    ["l", "lead", "Chat with the lead", "lead"],
    ["v", "live", "Live view", "live"],
    ["i", "inbox", "Needs you", "inbox"],
    ["c", "changes", "Changes", "changes"],
    ["p", "plan", "Plan", "plan"],
    ["t", "activity", "Messages", "msg"],
    ["a", "agents", "Team", "agents"],
    ["h", "history", "History", "wait"],
    ["u", "usage", "Usage", "usage"],
  ]
  /** Not part of a share link. */
  const OWN_PAGES = ["history", "usage"]
  const pages = () => PAGES.filter((p) => !W.viewOnly || !OWN_PAGES.includes(p[1]))
  function shortcuts() {
    const mod = /Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌘" : "Ctrl"
    const groups = [["Go to", pages().map((p) => [[p[0].toUpperCase()], p[2]])]]
    if (!W.viewOnly)
      groups.push(
        [
          "Do",
          [
            [[mod, "K"], "Command menu"],
            [["N"], "New agent"],
            [["M"], "Write a message"],
            [["/"], "Write a command"],
          ],
        ],
        [
          "When an agent asks",
          [
            [["Y"], "Allow"],
            [["N"], "Deny"],
            [["1", "–", "9"], "Pick an answer"],
            [["Enter"], "Next question, or send"],
          ],
        ],
        [
          "In the message box",
          [
            [["Enter"], "Send"],
            [["Shift", "Enter"], "New line"],
            [["↑"], "Your earlier messages"],
            [[mod === "⌘" ? "⌥" : "Alt", "V"], "Dictate"],
            [["@"], "Name an agent or a file"],
            [["Esc"], "Leave the box"],
          ],
        ],
      )
    groups.push([
      "Anywhere",
      [
        [["?"], "This list"],
        [["Esc"], "Close what’s open"],
      ],
    ])
    const sc = layer(
      `<div class="dlg keys" role="dialog" aria-modal="true" aria-labelledby="keys-t"><div class="dlg-h"><h2 id="keys-t">Keyboard shortcuts</h2><button class="ib" type="button" data-x aria-label="Close">${icon("x")}</button></div><div class="keys-g">${groups
        .map(
          ([title, rows]) =>
            `<section><h3>${title}</h3><dl>${rows.map(([ks, what]) => `<div><dt>${what}</dt><dd>${ks.map((k) => (k === "–" ? "–" : `<kbd>${k}</kbd>`)).join(" ")}</dd></div>`).join("")}</dl></section>`,
        )
        .join("")}</div></div>`,
    )
    sc.querySelector("[data-x]").focus({ preventScroll: true })
  }

  // ── the command menu ──
  function paletteItems() {
    const v = S.view
    const items = pages().map((p) => ["Go to", p[2], p[3], () => W.go(p[1]), p[0].toUpperCase()])
    items.push(["Start", "New agent", "plus", () => newAgent(), "N"], ["Start", "New chat", "edit", W.newChat, ""])
    for (const a of v?.agents || []) {
      items.push(["Agents", a.name, a, () => W.go("agent", a.id), W.stateOf(a).word])
      if (a.workspace?.files.length && a.workspace.mode === "worktree")
        items.push(["Agents", `Merge ${a.name}`, "merge", () => merge(a.id), `+${a.workspace.added} −${a.workspace.removed}`])
      if (a.status === "busy")
        items.push(["Agents", `Interrupt ${a.name}`, "stop", () => act("/api/interrupt", { agentId: a.id }, `Interrupted ${a.name}`), ""])
    }
    for (const c of commands())
      items.push([
        "Commands",
        slash(c),
        "cmd",
        () => (c.allowed === false ? toast(c.why || "Not available in the browser", "err") : commandForm(slash(c))),
        c.allowed === false ? c.why || "Not from the browser" : c.description,
        c.allowed === false,
      ])
    for (const l of W.LEVELS) items.push(["When agents ask you", l[1], "bolt", () => setAutonomy(l[0]), l[2]])
    items.push(["View", S.coord ? "Hide coordination calls" : "Show coordination calls", "eye", toggleCoord, "Messages, waits and merges between agents"])
    items.push(["View", S.verbose ? "Fold thoughts and output" : "Show thoughts and full output", "think", () => setVerbose(!S.verbose), ""])
    items.push(["View", "Keyboard shortcuts", "cmd", shortcuts, "?"])
    items.push([
      "You",
      W.notifyOn() ? "Turn off notifications" : "Notify me when I’m away",
      "alert",
      () => W.notifyToggle(),
      "An agent needs you, or the team is done",
    ])
    if (W.canInstall()) items.push(["You", "Install Baton as an app", "fetch", () => W.installApp(), "Its own window"])
    items.push(["You", "Change your name", "edit", () => askName(), S.me || "web"])
    items.push(["You", "Paired devices", "device", devices, "Who can reach this run"])
    return items
  }
  function palette(start) {
    const all = paletteItems()
    let sel = 0
    let shown = all
    const sc = layer(
      `<div class="pal" role="dialog" aria-modal="true" aria-label="Command menu"><button class="ib pal-x" type="button" data-x aria-label="Close">${icon("x")}</button><input class="field" placeholder="Find a command, an agent, a page" autocomplete="off" aria-label="Find a command, an agent or a page" role="combobox" aria-expanded="true" aria-controls="pal-l"><div id="pal-l" role="listbox" aria-label="Results"></div></div>`,
    )
    const input = sc.querySelector("input")
    const list = sc.querySelector("#pal-l")
    const draw = () => {
      const q = input.value.toLowerCase().trim()
      const words = q.split(/\s+/)
      shown = all.filter((x) => words.every((w) => `${x[0]} ${x[1]} ${x[4]}`.toLowerCase().includes(w)))
      // a name that starts with what you typed comes first
      if (q)
        shown = shown
          .map((x, i) => ({ x, i, s: x[1].toLowerCase().replace("/", "").startsWith(q.replace("/", "")) ? 0 : 1 }))
          .sort((a, b) => a.s - b.s || a.i - b.i)
          .map((y) => y.x)
      sel = Math.min(sel, Math.max(0, shown.length - 1))
      let g = ""
      list.innerHTML = shown.length
        ? shown
            .map((x, i) => {
              const head = !q && x[0] !== g ? `<h3>${esc(x[0])}</h3>` : ""
              g = x[0]
              return `${head}<div class="pal-i${i === sel ? " on" : ""}${x[5] ? " no" : ""}" id="pi-${i}" role="option" aria-selected="${i === sel}" data-pi="${i}">${typeof x[2] === "string" ? icon(x[2]) : W.logo(x[2])}<b>${esc(x[1])}</b><small>${esc(x[4] || "")}</small></div>`
            })
            .join("")
        : `<p class="faint pad">Nothing matches “${esc(input.value)}”.</p>`
      input.setAttribute("aria-activedescendant", `pi-${sel}`)
      list.querySelector(".on")?.scrollIntoView({ block: "nearest" })
    }
    const run = (i) => {
      closeLayer(true)
      shown[i]?.[3]()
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
      }
    })
    list.addEventListener("click", (e) => {
      const el = e.target.closest("[data-pi]")
      if (el) run(Number(el.dataset.pi))
    })
    input.value = start || ""
    draw()
    input.focus()
  }

  // ── the rest ──
  function merge(id) {
    const a = W.agentById(id)
    const ws = a?.workspace
    const left = W.unsent(id)
    dialog({
      title: `Merge ${esc(a ? a.name : "this agent")}’s work?`,
      body: ws
        ? `${plural(ws.files.length, "file")}, ${W.delta(ws.added, ws.removed)}, into ${esc(S.view.branch || "the project")}.${left ? ` ${plural(left, "comment")} on it ${left === 1 ? "hasn’t" : "haven’t"} been sent.` : ""}`
        : "Its work lands in the project.",
      ok: "Merge",
      done: () =>
        act("/api/merge", { agentId: id, confirm: true }).then((r) => {
          if (r)
            toast(`${a ? `${a.name}: ` : ""}merge ${r.status}${r.detail ? `. ${r.detail}` : ""}`, r.status === "merged" || r.status === "queued" ? "" : "err")
        }),
    })
  }
  function stopAgent(id) {
    const a = W.agentById(id)
    if (a)
      dialog({
        title: `Stop ${esc(a.name)}?`,
        body: "Unmerged changes stay in its worktree.",
        ok: "Stop agent",
        danger: true,
        done: () => runCommand(`/kill ${a.name}`, true),
      })
  }
  function setAutonomy(mode) {
    const run = () => act("/api/autonomy", { mode }, `Agents now ask: ${mode}`)
    if (mode !== "yolo") return run()
    dialog({
      title: "Switch to YOLO?",
      body: "Every agent acts without asking and without a sandbox until you switch back.",
      ok: "Switch to YOLO",
      danger: true,
      done: run,
    })
  }
  function setVerbose(on) {
    S.verbose = on
    store.set("verbose", on)
    // what you opened or closed by hand gives way to the new default
    S.open.clear()
    S.shut.clear()
    store.set("open", [])
    S.ui++
    W.render()
  }
  function toggleCoord() {
    S.coord = !S.coord
    store.set("coord", S.coord)
    S.ui++
    W.render()
  }
  /** A clipped result or message, whole (fetched on demand). */
  function openFull(msg, result, from) {
    api(`/api/full?msg=${encodeURIComponent(msg)}${result ? `&result=${encodeURIComponent(result)}` : ""}`).then(
      (r) => {
        const sc = layer(
          `<div class="dlg full" role="dialog" aria-modal="true" aria-labelledby="full-t"><div class="dlg-h"><h2 id="full-t">${esc(result ? "Result" : "Message")} from ${esc(from || "an agent")}</h2><button class="ib" type="button" data-fc aria-label="Copy" title="Copy">${icon("copy")}</button><button class="ib" type="button" data-x aria-label="Close">${icon("x")}</button></div><div class="md">${W.md(r.text)}</div></div>`,
        )
        sc.querySelector("[data-fc]").onclick = () => copy(r.text)
        sc.querySelector("[data-x]").focus()
      },
      (e) => toast(e.message, "err"),
    )
  }
  function learnedList() {
    api("/api/learned").then(
      (r) => {
        const rows = r.learned
          .slice()
          .reverse()
          .map(
            (l) =>
              `<li><span><b>${esc(l.text)}</b><small>${esc(l.date)}, ${esc(l.where)}: “${esc(l.source?.quote || "")}”</small></span><button class="lk" type="button" data-unlearn="${esc(l.id)}">Undo</button></li>`,
          )
          .join("")
        const sc = dialog({
          title: "What Baton learned from you",
          html: rows ? `<ul class="rows">${rows}</ul>` : "<p>Nothing yet. When you correct the team, Baton offers to keep it as a rule.</p>",
          ok: "Done",
          cancel: false,
          easy: true,
        })
        for (const b of sc.querySelectorAll("[data-unlearn]"))
          b.onclick = () => act("/api/learn/undo", { id: b.dataset.unlearn }, (x) => `Forgotten: ${x.learned.text}`).then(learnedList)
      },
      (e) => toast(e.message, "err"),
    )
  }
  /** Paired devices: who can reach this run, and signing them out. */
  function devices() {
    api("/api/devices").then(
      (r) => {
        const row = (id, name, meta, me) =>
          `<li><span><b>${esc(name)}</b>${me ? ' <span class="faint">this device</span>' : ""}<small>${meta}</small></span>${id === "legacy" ? "" : `<button class="lk" type="button" data-dev-rename="${esc(id)}">Rename</button>`}<button class="lk" type="button" data-dev-revoke="${esc(id)}">${id === "legacy" ? "Revoke" : "Sign out"}</button></li>`
        const seen = (x) => (W.ago(x.lastSeen) === "now" ? "here now" : `seen ${W.ago(x.lastSeen)} ago`)
        const list =
          r.devices.map((x) => row(x.id, x.name, `${seen(x)}, paired ${new Date(x.createdAt).toLocaleDateString()}`, r.current === x.id)).join("") +
          (r.legacy ? row("legacy", "Old shared link", "Works for anyone who has it", r.current === "legacy") : "")
        const sc = dialog({
          title: "Paired devices",
          html: `<ul class="rows">${list || "<li>None yet</li>"}</ul><button class="btn sm quiet bad" type="button" data-dev-revoke="all">Sign out everything</button>`,
          ok: "Done",
          cancel: false,
          easy: true,
        })
        for (const b of sc.querySelectorAll("[data-dev-revoke]"))
          b.onclick = () => {
            const id = b.dataset.devRevoke
            const body = id === "all" ? { all: true } : id === "legacy" ? { legacy: true } : { deviceId: id }
            act("/api/devices/revoke", body, "Signed out").then(() => (id === "all" || id === r.current ? location.reload() : devices()))
          }
        for (const b of sc.querySelectorAll("[data-dev-rename]"))
          b.onclick = () => {
            const id = b.dataset.devRename
            dialog({
              title: "Rename this device",
              label: "Name",
              input: r.devices.find((x) => x.id === id)?.name || "",
              ok: "Rename",
              done: (v) => (v ? act("/api/devices/rename", { deviceId: id, name: v }).then(devices) : devices()),
            })
          }
      },
      (e) => toast(e.message, "err"),
    )
  }
  function askName(then) {
    dialog({
      title: "What’s your name?",
      body: "Others watching this run see it next to what you send and approve.",
      label: "Your name",
      input: S.me || "",
      placeholder: "e.g. Sam",
      ok: "Continue",
      cancel: S.me ? "Cancel" : false,
      done: (v) => {
        S.me = (v || S.me || "web").slice(0, 40)
        store.set("name", S.me)
        if (then) then()
        else W.render()
      },
    })
  }

  // ── notices over the conversation: the wrong folder, what happened while you were away ──
  function moveProject(workers) {
    const w = S.view?.wrongProject
    if (!w?.guess) return
    act("/api/project/move", Object.assign({ confirm: true }, workers ? { workers } : {})).then((r) => {
      if (!r) return
      if (r.ok) return toast(`Moving to ${r.to}. Open the web view again from there (baton web).`)
      if (!r.workers?.length) return toast(r.error || "Could not move", "err")
      dialog({
        title: "Agents are still running",
        body: esc(`${r.workers.join(", ")} still work in ${w.root}. Stop them and move? To merge their work first, use /move --merge in the terminal.`),
        ok: "Stop them and move",
        danger: true,
        done: () => moveProject("stop"),
      })
    })
  }
  const AWAY_MS = 5 * 60_000
  function awayCard() {
    const g = S.away
    if (!g) return ""
    const row = (cls, ic, text) => `<li class="${cls}">${icon(ic)}<span>${esc(text)}</span></li>`
    const who = (x) => `${x.agent}${x.detail ? `: ${x.detail}` : ""}`
    const waiting = (list, w) => (list.length ? [row("wait-t", "inbox", `${plural(list.length, w)} waiting for you`)] : [])
    const rows = [
      ...g.merged.map((x) => row("plus", "ok", `${x.agent} merged ${plural(x.files, "file")}`)),
      ...g.failed.map((x) => row("minus", "alert", who(x))),
      ...g.completed.slice(0, 4).map((x) => row("plus", "ok", who(x))),
      ...g.reviews.map((x) =>
        row(x.verdict === "approve" ? "plus" : "minus", "ok", `${x.reviewer} ${x.verdict === "approve" ? "approved" : "asked for changes on"} ${x.agent}`),
      ),
      ...waiting(g.questionsWaiting, "question"),
      ...waiting(g.approvalsWaiting, "approval"),
      ...(g.planWaiting ? [row("wait-t", "inbox", "The plan is waiting for your approval")] : []),
    ]
    return (
      `<section class="notice" aria-label="While you were away"><header><b>While you were away</b><span class="faint">${esc(g.headline)}</span><button class="ib" type="button" data-away-close aria-label="Put away">${icon("x")}</button></header>` +
      `${rows.length ? `<ul>${rows.slice(0, 8).join("")}</ul>` : ""}</section>`
    )
  }
  function banner() {
    const w = S.view?.wrongProject
    const wrong = w
      ? `<section class="notice"><p>${esc(`Baton is running in ${w.root}. Is that the wrong project?`)}</p><div class="acts">${w.guess ? `<button class="btn sm" type="button" data-wp="move">Move to ${esc(w.guess)}</button>` : ""}<button class="btn sm quiet" type="button" data-wp="ignore">Stay here</button></div></section>`
      : ""
    W.setHTML($("banner"), wrong + awayCard())
  }
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") {
      S.hiddenAt = W.now()
      return
    }
    const since = S.hiddenAt
    S.hiddenAt = 0
    if (!since || W.now() - since < AWAY_MS) return
    api(`/api/digest?since=${since}`).then(
      (r) => {
        if (!r.digest || r.digest.empty) return
        S.away = r.digest
        W.render()
      },
      () => {},
    )
  })

  // ── one handler for every button ──
  const ON = {
    toggle: (v, t) => W.toggle(v, t),
    full: (v, _t, d) => openFull(v, d.fullResult, d.fullFrom),
    copyPre: (_v, t) => copy(t.closest(".code").querySelector("code").textContent),
    copy: (v) => {
      const it = Object.values(S.feeds)
        .flat()
        .find((x) => x.id === v)
      if (it) copy(it.output || "")
    },
    cardCopy: (v) => copy(S.cards.find((c) => c.id === v)?.out || ""),
    cardX: (v) => {
      S.cards = S.cards.filter((c) => c.id !== v)
      W.render()
    },
    earlier: (v) => W.earlier(v),
    go: (v) => (v === "chat" ? (S.chat && W.agentById(S.chat) ? W.go("agent", S.chat) : W.go("lead")) : W.go(v)),
    mode: setAutonomy,
    merge,
    rvopen: (v) => W.go("diff", v),
    rvc: (v) => W.rvComment(v),
    rvsend: (v) => W.rvSend(v),
    rvx: (v) => W.rvDrop(v),
    rvr: (v, _t, d) => W.rvDrop(d.rvid, v),
    int: (v) => act("/api/interrupt", { agentId: v }, "Interrupted"),
    cancel: (v, t) => {
      t.disabled = true
      return act("/api/cancel", { inputId: v }, "Message cancelled").then(() => (t.disabled = false))
    },
    edit: (v, t) => {
      // back into the composer to change it: it leaves the queue, sending it again queues it again
      const p = (S.view.pending || []).find((x) => x.id === v)
      if (!p) return
      if ($("text").value.trim() || S.pastes.length) return toast("Send or clear what you’re writing first: this message needs the box.", "err")
      t.disabled = true
      // the page holds only the start of a long one: have all of it before it leaves the queue
      return api(`/api/pending?id=${encodeURIComponent(p.id)}`)
        .then(
          (r) =>
            act("/api/cancel", { inputId: p.id }).then((gone) => {
              if (gone) prefill(p.to && W.chatAgent()?.id !== p.agentId ? `@${p.to} ${r.text}` : r.text)
            }),
          (e) => toast(e.message, "err"),
        )
        .then(() => {
          t.disabled = false
        })
    },
    qsend: (v, _t, d) => W.sendAnswers(v, d.qagent),
    qnext: (v) => W.qstep(v, 1),
    qback: (v) => W.qstep(v, -1),
    qdecline: (v, _t, d) => W.postAnswer(v, d.qagent, { decline: true }, "Told the agent you won’t answer"),
    kill: stopAgent,
    lo: (v, _t, d) => {
      const item = S.view.attention[Number(d.i)]
      if (item?.batchId) W.decideLeftovers(item, v)
    },
    loend: (v) => act("/api/leftovers/end", { pid: Number(v) }, (r) => (r.ok ? `Ended ${r.name || "it"}` : "Couldn’t end it")),
    sleep: (v) => act("/api/sleep", { agentId: v }, (r) => (r.ok ? "Asleep. It wakes on the next message." : `Can’t sleep: ${r.reason || "not now"}`)),
    cmd: prefill,
    run: (v) => {
      W.closeMenu()
      return runCommand(v)
    },
    form: commandForm,
    new: (v) => newAgent(v),
    projects: (_v, t) => W.pickProject(t),
    newchat: () => W.newChat(),
    resume: (v) => W.resume(v),
    runName: (v) => W.editRun(v, false),
    runPin: (v) => W.editRun(v, true),
    wp: (v) => {
      if (v === "ignore")
        return act("/api/project/ignore", {}, "Baton won’t ask about this folder again").then(() => {
          S.view.wrongProject = undefined
          W.render()
        })
      const w = S.view.wrongProject
      dialog({
        title: "Move this session",
        body: esc(`Baton moves the lead, its queued messages and the plan from ${w.root} to ${w.guess}.`),
        ok: "Move",
        done: () => moveProject(),
      })
    },
    palette: () => palette(),
    commands: () => palette("/"),
    model: (v) => W.pickModel(v),
    to: (_v, t) => W.pickRecipient(t),
    attach: (_v, t) => W.attach(t),
    dlv: (_v, t) => W.pickDelivery(t),
    qdlv: (v, t) => W.changeDelivery(t, v),
    learned: learnedList,
    devices,
    coordsw: toggleCoord,
    verbose: () => setVerbose(!S.verbose),
    dismissAll: () =>
      W.dismiss(
        W.inbox()
          .map((x) => x.a)
          .filter((a) => W.DISMISSABLE[a.kind]),
      ),
    restore: () => {
      S.dismissed.clear()
      store.set("dismissed", [])
      W.render()
    },
    awayClose: () => {
      S.away = null
      W.render()
    },
    askfold: () => W.foldAsk(),
    live: (v) => W.showAll(v === "all"),
    uby: (v) => W.usageBy(v),
    udays: (v) => W.usageDays(v),
    utable: () => W.usageTable(),
    found: (v, _t, d) => W.openFound(v, d.foundAgent),
    notify: () => W.notifyToggle(),
    install: () => W.installApp(),
    shortcuts,
    menu: () => {
      S.menu = !S.menu
      W.render()
    },
    a: (v, _t, d) => {
      const item = S.view.attention[Number(d.i)]
      if (item) W.decide(item, v)
    },
    agent: (v) => (v === S.view.lead?.id ? W.go("lead") : W.go("agent", v)),
  }
  const NAMES = Object.keys(ON)
  doc.addEventListener("click", (e) => {
    const t = e.target.closest("button")
    if (!t || t.getAttribute("aria-busy") === "true") return
    const name = NAMES.find((n) => t.dataset[n] !== undefined)
    const wait = name && ON[name](t.dataset[name], t, t.dataset)
    if (!wait?.then) return
    // the button waits with you until Baton answers
    t.setAttribute("aria-busy", "true")
    const done = () => t.removeAttribute("aria-busy")
    wait.then(done, done)
  })
  doc.addEventListener("submit", (e) => {
    if (!e.target.hasAttribute("data-plan-note")) return
    e.preventDefault()
    W.sendPlanNote()
  })

  // ── keyboard ──
  doc.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault()
      if (viewOnly) return
      // your name, asked once, has to be answered: the page starts after it
      if ($("layer").querySelector("[data-keep]")) return
      if (layerOpen()) closeLayer(true)
      else palette()
      return
    }
    if (e.key === "Escape" && layerOpen()) return $("layer").querySelector("[data-keep]") ? undefined : closeLayer(true)
    if (e.key === "Escape" && S.menu) return W.closeMenu()
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(doc.activeElement?.tagName)
    if (typing || e.ctrlKey || e.metaKey || e.altKey || layerOpen() || !S.view) return
    const k = e.key.toLowerCase()
    if (k === "?") {
      e.preventDefault()
      return shortcuts()
    }
    const page = pages().find((p) => p[0] === k)
    if (page) return instantly(() => W.go(page[1]))
    if (viewOnly) return
    if (k === "/" || k === "m") {
      e.preventDefault()
      if (k === "/" && $("composer").hidden) return palette("/")
      return prefill("")
    }
    const at = W.docked().cur?.a
    const asks = at?.kind === "approval" && !$("ask").hidden && !W.askFolded(at)
    if (e.key === "n" && !asks) {
      e.preventDefault()
      return newAgent()
    }
    if (asks && (k === "y" || k === "n")) W.respond(at, k === "y" ? "allow" : "deny")
  })
  /** Keyboard-driven changes happen at once: nothing slides for that frame. */
  function instantly(fn) {
    const root = doc.documentElement
    root.classList.add("no-motion")
    fn()
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove("no-motion")))
  }
  const { viewOnly } = W

  Object.assign(W, {
    toast,
    dialog,
    layer,
    adapterOf,
    closeLayer,
    commands,
    commandForm,
    runCommand,
    loadCommands,
    loadCatalog,
    newAgent,
    merge,
    askName,
    banner,
    slash,
  })
}
