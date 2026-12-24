// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * Picking things: a small menu that opens at its button (who a message goes to, how it gets there, a file
 * to attach), and the model picker: every agent CLI on this computer, its models, and how hard it thinks.
 */
export function webPickers(W) {
  const { S, $, doc, esc, icon, store, api } = W

  /**
   * A menu at `anchor`: `items(q, redraw)` gives [{ mark, label, note, cur }], arrows move, Enter picks,
   * typing in `search` filters. On a phone it's a sheet from below.
   */
  function menu(anchor, o) {
    const at = anchor.getBoundingClientRect()
    const sc = W.layer(
      `<div class="pop" role="dialog" aria-modal="true" aria-labelledby="pop-t"><h2 id="pop-t">${esc(o.title)}</h2>${o.search ? `<input class="field" autocomplete="off" placeholder="${esc(o.search)}" aria-label="${esc(o.search)}" aria-controls="pop-l">` : ""}` +
        `<div class="pop-l" id="pop-l" role="listbox" tabindex="0" aria-labelledby="pop-t"></div></div>`,
    )
    sc.classList.add("at-btn")
    const box = sc.firstElementChild
    const input = sc.querySelector("input")
    const list = sc.querySelector(".pop-l")
    let shown = []
    let sel = -1
    const place = () => {
      const h = box.offsetHeight
      const below = window.innerHeight - at.bottom - 12
      box.style.left = `${Math.max(12, Math.min(o.right ? at.right - box.offsetWidth : at.left, window.innerWidth - box.offsetWidth - 12))}px`
      box.style.top = `${h + 8 < below ? at.bottom + 4 : Math.max(12, at.top - h - 4)}px`
    }
    const draw = () => {
      shown = o.items(input ? input.value.trim() : "", draw)
      if (sel < 0)
        sel = Math.max(
          0,
          shown.findIndex((x) => x.cur),
        )
      sel = Math.min(sel, Math.max(0, shown.length - 1))
      list.innerHTML = shown.length
        ? shown
            .map(
              (x, i) =>
                `<div class="pop-i${i === sel ? " on" : ""}" id="po-${i}" role="option" aria-selected="${!!x.cur}" data-po="${i}">${x.mark || "<span></span>"}<span class="pv"><b title="${esc(x.label)}">${esc(x.label)}</b>${x.note ? `<small>${esc(x.note)}</small>` : ""}</span>${x.cur ? icon("ok", "cur") : ""}</div>`,
            )
            .join("")
        : `<p class="faint pad">${esc(o.none || "Nothing here")}</p>`
      ;(input || list).setAttribute("aria-activedescendant", `po-${sel}`)
      list.querySelector(".on")?.scrollIntoView({ block: "nearest" })
      place()
    }
    const pick = (i) => {
      const x = shown[i]
      if (!x) return
      W.closeLayer(true)
      o.pick(x)
    }
    sc.addEventListener("keydown", (e) => {
      const n = shown.length
      if (!n && e.key.startsWith("Arrow")) return
      if (e.key === "ArrowDown") sel = (sel + 1) % n
      else if (e.key === "ArrowUp") sel = (sel + n - 1) % n
      else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault()
        return pick(sel)
      } else return
      e.preventDefault()
      draw()
    })
    input?.addEventListener("input", () => {
      sel = 0
      draw()
    })
    list.addEventListener("click", (e) => {
      const el = e.target.closest("[data-po]")
      if (el) pick(Number(el.dataset.po))
    })
    draw()
    ;(input && !W.phone() ? input : list).focus({ preventScroll: true })
  }

  // ── how a message reaches an agent that is working ──
  const WAYS = [
    ["queue", "Queue", "wait", "Waits until it finishes its turn"],
    ["steer", "Steer", "steer", "Goes into the turn it’s working on"],
    ["interrupt", "Stop and send", "stop", "Stops the turn, then sends this"],
  ]
  const kept = store.get("delivery")
  S.delivery = WAYS.some((w) => w[0] === kept) ? kept : "queue"
  const way = (id) => WAYS.find((w) => w[0] === id) || WAYS[0]
  const waysMenu = (anchor, title, cur, pick) =>
    menu(anchor, {
      title,
      right: true,
      items: () => WAYS.map((w) => ({ id: w[0], mark: icon(w[2]), label: w[1], note: w[3], cur: w[0] === cur })),
      pick: (x) => pick(x.id),
    })
  const pickDelivery = (anchor) =>
    waysMenu(anchor, "While the agent works", S.delivery, (id) => {
      S.delivery = id
      store.set("delivery", id)
      W.target()
      $("text").focus()
    })
  /** The same choice for a message that is already waiting. */
  function changeDelivery(anchor, inputId) {
    const p = (S.view.pending || []).find((x) => x.id === inputId)
    if (!p) return
    waysMenu(anchor, "This message", p.mode, (id) => {
      if (id !== p.mode) W.act("/api/deliver", { inputId, delivery: id }, id === "interrupt" ? "Stopped its turn and sent it" : "Sent into its turn")
    })
  }

  // ── who it goes to ──
  function pickRecipient(anchor) {
    const here = W.chatAgent()
    const to = W.recipient()
    menu(anchor, {
      title: "Send to",
      items: () =>
        W.agentsAll()
          .filter((a) => a.status !== "exited")
          .map((a) => ({ id: a.id, mark: W.logo(a), label: W.nameOf(a), note: W.doing(a), cur: to?.id === a.id }))
          .concat(
            S.view.agents.length > 1 ? [{ id: "all", mark: icon("agents"), label: "Everyone", note: "The lead and every agent", cur: S.to === "all" }] : [],
          ),
      none: "No agents yet. The lead starts with your first message.",
      pick: (x) => {
        S.to = x.id === here?.id ? "" : x.id
        // an @name typed at the start would win over the choice: it goes
        const text = $("text")
        text.value = text.value.replace(/^@([\w.-]+)\s*/, (whole, n) => (n === "all" || W.agentNamed(n) ? "" : whole))
        W.grow()
        W.target()
        text.focus()
      },
    })
  }

  // ── another project: in a tab of its own, so this team keeps running ──
  function pickProject(anchor) {
    menu(anchor, {
      title: "Projects",
      search: "Find a project",
      none: "No such project",
      items: (q) =>
        S.projects
          .filter((p) => `${p.name} ${p.root}`.toLowerCase().includes(q.toLowerCase()))
          .map((p) => ({ id: p.id, mark: icon(p.running ? "agents" : "read"), label: p.name, note: p.root, cur: p.current })),
      pick: (p) => {
        if (p.cur) return
        // the tab opens in the click, or the browser blocks it
        const tab = window.open("", "_blank")
        const fail = (e) => {
          tab?.close()
          W.toast(e || "That project didn’t open", "err")
        }
        if (!tab) return W.toast("Your browser blocked the new tab. Allow pop-ups for this page and try again.", "err")
        W.toast(`Opening ${p.label}`)
        api("/api/projects/open", { id: p.id }).then(
          (r) => {
            if (!r.ok || !/^https?:/.test(r.url || "")) return fail(r.error)
            tab.opener = null
            tab.location.href = r.url
          },
          (e) => fail(e.message),
        )
      },
    })
  }

  // ── a file: one of the project's, or a text file from this device ──
  function insert(t) {
    const text = $("text")
    const at = text.selectionStart
    const pad = at > 0 && !/\s/.test(text.value[at - 1]) ? " " : ""
    text.value = `${text.value.slice(0, at)}${pad}${t} ${text.value.slice(text.selectionEnd)}`
    const pos = at + pad.length + t.length + 1
    text.setSelectionRange(pos, pos)
    W.grow()
    W.target()
    text.focus()
  }
  function fromDevice() {
    const f = doc.createElement("input")
    f.type = "file"
    f.onchange = async () => {
      const file = f.files?.[0]
      if (!file) return
      if (file.size > 400_000) return W.toast(`${file.name} is too long to send (the limit is 400 KB)`, "err")
      const body = await file.text()
      if (body.includes("\u0000")) return W.toast("Only text files can be sent from this device. For an image, pick one in the project.", "err")
      W.addPaste(`${file.name}:\n\n${body}`, file.name)
      $("text").focus()
    }
    f.click()
  }
  function attach(anchor) {
    let timer = 0
    const get = (q, redraw) => {
      clearTimeout(timer)
      timer = setTimeout(
        () =>
          api(`/api/files?q=${encodeURIComponent(q)}`).then(
            (r) => {
              if (S.files.size > 60) S.files.clear()
              S.files.set(q, r.files || [])
              if (anchor.isConnected && doc.querySelector(".pop")) redraw()
            },
            (e) => W.toast(e.message, "err"),
          ),
        q ? 120 : 0,
      )
    }
    menu(anchor, {
      title: "Attach a file",
      search: "Find a file in the project",
      none: "No such file",
      items: (q, redraw) => {
        const got = S.files.get(q)
        if (!got) get(q, redraw)
        const files = (got || [])
          .slice(0, 30)
          .map((f) => ({ file: f.path, mark: icon("read"), label: f.path.split("/").pop(), note: f.path.split("/").slice(0, -1).join("/") }))
        return (q ? [] : [{ device: true, mark: icon("device"), label: "Text file from this device" }]).concat(files)
      },
      pick: (x) => {
        if (x.device) return fromDevice()
        S.picked.add(x.file)
        insert(`@${x.file}`)
      },
    })
  }

  // ── models ──
  const cliMark = (a) => (a.id === "baton" ? W.MARK.replace("<svg ", '<svg class="logo" ') : W.glyph(a.logo || W.logoName(a.id)))
  /** The catalogue's entry for the model an agent runs: agents report long ids for short names. */
  function currentModel(list, model) {
    if (!model) return list.find((m) => m.id === "default")
    const m = String(model).toLowerCase()
    return (
      list.find((x) => x.id.toLowerCase() === m || (x.name || "").toLowerCase() === m) ||
      list.filter((x) => x.id.length > 3 && x.id !== "default" && m.includes(x.id.toLowerCase())).sort((x, y) => y.id.length - x.id.length)[0]
    )
  }
  /** The name people know a model by. */
  const modelLabel = (adapter, id) => currentModel(W.adapterOf({ adapter })?.models || [], id)?.name || id || "Default model"
  const modelName = (a) => (a ? currentModel(W.adapterOf(a)?.models || [], a.model)?.name || a.model || "Default model" : "")

  function pickModel(id) {
    const agent = () => W.agentById(id)
    const a0 = (id && agent()) || W.recipient() || S.view.lead
    if (!a0) return W.toast("The lead starts with your first message; pick its model then.", "err")
    id = a0.id
    const who = a0.lead ? "lead" : a0.name
    const own = () => W.adapterOf(agent() || a0)?.id
    const st = { ad: "", q: "", sel: -1, pick: null, effort: "", busy: "" }
    const sc = W.layer(
      `<div class="mp" role="dialog" aria-modal="true" aria-labelledby="mp-t"><div class="mp-h">${`<span class="hl" aria-hidden="true">${W.logo(a0)}</span>`}<h2 id="mp-t">Model for ${esc(a0.lead ? "the lead" : a0.name)}</h2><button class="ib" type="button" data-x aria-label="Close">${icon("x")}</button></div>` +
        '<input class="field" autocomplete="off" placeholder="Search every model" aria-label="Search every model" role="combobox" aria-expanded="true" aria-controls="mp-m">' +
        '<div class="mp-a" id="mp-a" role="group" aria-label="Agents on this computer"></div><div class="mp-m" id="mp-m" role="listbox" aria-label="Models" tabindex="0"></div><div class="mp-f" id="mp-f"></div></div>',
    )
    const input = sc.querySelector("input")
    let rows = []
    const clis = () =>
      (S.catalog?.adapters || []).slice().sort((x, y) => Number(y.id === own()) - Number(x.id === own()) || Number(y.installed) - Number(x.installed))
    const cli = (x) => clis().find((c) => c.id === x)
    const hits = (c) => {
      const words = st.q.toLowerCase().split(/\s+/).filter(Boolean)
      return (c.models || []).filter((m) => words.every((w) => `${c.name} ${m.id} ${m.name || ""}`.toLowerCase().includes(w)))
    }
    function draw() {
      if (!sc.isConnected) return
      const all = clis()
      if (!all.length) {
        $("mp-m").innerHTML = '<div class="skel pad" aria-busy="true"><i></i><i></i><i></i><span class="sr">Looking for agents on this computer</span></div>'
        return
      }
      if (!st.ad) st.ad = own() || all[0].id
      const a = agent() || a0
      $("mp-a").innerHTML = all
        .map((c) => {
          const n = hits(c).length
          return `<button type="button" class="mp-c${c.installed ? "" : " off"}${st.q && !n ? " none" : ""}" data-mpc="${esc(c.id)}" aria-pressed="${!st.q && c.id === st.ad}">${cliMark(c)}${c.installed ? `<b>${esc(c.name)}</b><small>${n || ""}</small>` : `<span><b>${esc(c.name)}</b><small>not installed</small></span>`}</button>`
        })
        .join("")
      rows = []
      let h = ""
      for (const c of st.q ? all.filter((x) => x.installed) : [cli(st.ad)]) {
        let list = hits(c)
        const cur = c.id === own() ? currentModel(c.models || [], a.model) : null
        // a model the catalogue doesn't list is still the one it runs
        if (c.id === own() && !cur && a.model && !st.q) list = [{ id: a.model, name: a.model }].concat(list)
        if (st.q && list.length) h += `<h3>${esc(c.name)}</h3>`
        for (const m of list) {
          const on = st.pick ? st.pick.ad === c.id && st.pick.id === m.id : c.id === own() && (cur ? cur.id === m.id : a.model === m.id)
          if (on && st.sel < 0) st.sel = rows.length
          const i = rows.push({ ad: c.id, m }) - 1
          const name = m.name || m.id
          h += `<div class="mp-i${i === st.sel ? " on" : ""}" id="mm-${i}" role="option" aria-selected="${on}" data-mm="${i}">${st.busy === `${c.id}/${m.id}` ? '<span class="spin"></span>' : icon("ok", "cur")}<b>${esc(name)}</b>${name !== m.id ? `<small>${esc(m.id)}</small>` : ""}</div>`
        }
      }
      const c = cli(st.ad)
      if (!rows.length)
        h = `<p class="faint pad">${esc(
          st.q
            ? `No model matches “${st.q}”.`
            : c.installed
              ? `${c.name} chooses its own model.`
              : `${c.name} isn’t installed on this computer. Install it and sign in, and its models show up here.`,
        )}</p>`
      $("mp-m").innerHTML = h
      input.setAttribute("aria-activedescendant", `mm-${st.sel}`)
      $("mp-m").querySelector(".on")?.scrollIntoView({ block: "nearest" })
      foot()
    }
    /** What the bar below is about: the model you picked, the one a search points at, or just the CLI you opened. */
    const aim = () => {
      const r = st.q && !st.pick ? rows[st.sel] : null
      return st.pick || (r ? { ad: r.ad, id: r.m.id, name: r.m.name || r.m.id } : { ad: st.ad })
    }
    function foot() {
      const to = aim()
      const c = cli(to.ad)
      const mine = c.id === own()
      const eff = mine ? S.efforts[id] : st.effort
      const seg = c.installed && c.efforts?.length
      const word = (x) => (x === "xhigh" ? "X-high" : x.charAt(0).toUpperCase() + x.slice(1))
      W.setHTML(
        $("mp-f"),
        (seg
          ? `<span id="mp-e">Effort</span><div class="seg" role="radiogroup" aria-labelledby="mp-e">${c.efforts.map((x) => `<button type="button" role="radio" aria-checked="${x === eff}" class="${x === eff ? "on" : ""}" data-mpe="${esc(x)}">${esc(word(x))}</button>`).join("")}</div>`
          : "") +
          (mine
            ? seg
              ? ""
              : `<p>${esc(c.name)} has no effort setting.</p>`
            : c.installed
              ? `<button class="btn pri" type="button" data-mpstart>Start ${/^[aeiou]/i.test(c.name) ? "an" : "a"} ${esc(c.name)} agent${to.name ? ` with ${esc(to.name)}` : ""}</button><p>${esc(a0.lead ? "The lead" : a0.name)} stays on ${esc(cli(own())?.name || a0.adapter)}. Another CLI joins as a new agent.</p>`
              : ""),
      )
    }
    async function change(line, ok) {
      const r = await api("/api/command", { text: line }).catch((e) => ({ ok: false, error: e.message }))
      if (r.ok === false) W.toast(r.error || "That didn’t work", "err")
      else W.toast(r.output || ok)
      return r.ok !== false
    }
    async function choose(i) {
      const r = rows[i]
      if (!r || st.busy) return
      const name = r.m.name || r.m.id
      if (r.ad !== own()) {
        // the same row again starts it
        if (st.pick?.ad === r.ad && st.pick.id === r.m.id) return start()
        Object.assign(st, { pick: { ad: r.ad, id: r.m.id, name }, sel: i })
        return draw()
      }
      Object.assign(st, { busy: `${r.ad}/${r.m.id}`, sel: i, pick: null })
      draw()
      const ok = await change(`/model ${who} ${r.m.id}`, `${W.nameOf(a0)} now uses ${name}`)
      st.busy = ""
      if (ok && sc.isConnected) return W.closeLayer()
      draw()
    }
    async function start() {
      const to = aim()
      const c = cli(to.ad)
      const b = sc.querySelector("[data-mpstart]")
      b.setAttribute("aria-busy", "true")
      const r = await api("/api/spawn", { adapter: c.id, model: to.id, effort: st.effort || undefined, count: 1 }).catch((e) => ({
        ok: false,
        error: e.message,
      }))
      b.removeAttribute("aria-busy")
      if (r.ok === false || r.error) return W.toast(r.error || "It didn’t start", "err")
      if (sc.isConnected) W.closeLayer()
      W.toast(`Started ${(r.agents || []).map((x) => x.name).join(", ") || c.name}`)
    }
    const show = (ad) => {
      Object.assign(st, { ad, q: "", sel: -1, pick: null, effort: "" })
      input.value = ""
      draw()
    }
    sc.addEventListener("click", async (e) => {
      const t = e.target.closest("[data-mpc], [data-mm], [data-mpe], [data-mpstart]")
      if (!t) return
      if (t.dataset.mpc) {
        show(t.dataset.mpc)
        return sc.querySelector('.mp-c[aria-pressed="true"]')?.focus()
      }
      if (t.dataset.mm) return choose(Number(t.dataset.mm))
      if (t.dataset.mpstart !== undefined) return start()
      const level = t.dataset.mpe
      if (aim().ad !== own()) st.effort = st.effort === level ? "" : level
      else if (await change(`/effort ${who} ${level}`, `${W.nameOf(a0)} now thinks at ${level} effort`)) S.efforts[id] = level
      if (!sc.isConnected) return
      foot()
      sc.querySelector(`[data-mpe="${level}"]`)?.focus()
      W.render()
    })
    sc.addEventListener("keydown", (e) => {
      const n = rows.length
      const side = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
      const inList = e.target === input || e.target.id === "mp-m"
      if (e.target.closest(".mp-c") && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault()
        const b = e.target.closest(".mp-c")
        return (e.key === "ArrowDown" ? b.nextElementSibling : b.previousElementSibling)?.focus()
      }
      if (e.target.closest(".seg") && side) {
        e.preventDefault()
        return (side > 0 ? e.target.nextElementSibling : e.target.previousElementSibling)?.focus()
      }
      if (!inList) return
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n) st.sel = (st.sel + (e.key === "ArrowDown" ? 1 : n - 1) + (st.sel < 0 ? 1 : 0)) % n
      else if (side && !input.value) {
        const all = clis()
        const at = all.findIndex((c) => c.id === st.ad)
        e.preventDefault()
        return show(all[(at + side + all.length) % all.length].id)
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault()
        return choose(st.sel)
      } else return
      e.preventDefault()
      draw()
    })
    input.addEventListener("input", () => {
      Object.assign(st, { q: input.value.trim(), sel: input.value.trim() ? 0 : -1, pick: null })
      draw()
    })
    draw()
    if (!S.catalog) W.loadCatalog().then((r) => (r ? draw() : W.toast("Baton couldn’t list the agents on this computer. Close this and try again.", "err")))
    ;(W.phone() ? $("mp-m") : input).focus({ preventScroll: true })
  }

  Object.assign(W, { menu, way, pickDelivery, changeDelivery, pickRecipient, pickProject, attach, pickModel, modelName, modelLabel })
}
