// Baton website: copy buttons, on-page TOC highlight, search (/ or ctrl+k), the score's baton line.
// Everything here is an enhancement; pages read fine without it.
;(() => {
  const COPY = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>'
  const CHECK = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'

  // ── copy ──
  for (const pre of document.querySelectorAll(".prose pre")) {
    const b = document.createElement("button")
    b.type = "button"
    b.className = "copy"
    b.setAttribute("aria-label", "Copy the code")
    b.innerHTML = COPY
    b.addEventListener("click", () => copy(b, pre.querySelector("code")?.innerText ?? pre.innerText))
    pre.append(b)
  }
  for (const b of document.querySelectorAll("[data-copy]")) b.addEventListener("click", () => copy(b, b.dataset.copy))
  function copy(b, text) {
    navigator.clipboard?.writeText(text.replace(/\n$/, "")).then(() => {
      const label = b.getAttribute("aria-label")
      b.innerHTML = CHECK
      b.classList.add("done")
      b.setAttribute("aria-label", "Copied")
      setTimeout(() => {
        b.innerHTML = COPY
        b.classList.remove("done")
        b.setAttribute("aria-label", label)
      }, 1400)
    })
  }

  // ── hero: swap the still for the recording ──
  for (const a of document.querySelectorAll("[data-play]")) {
    a.addEventListener("click", (e) => {
      const win = a.closest("figure")?.querySelector("[data-video]")
      const img = win?.querySelector("img")
      if (!win || !img) return
      e.preventDefault()
      const v = document.createElement("video")
      Object.assign(v, { src: win.dataset.video, poster: img.src, muted: true, autoplay: true, controls: true, playsInline: true, width: img.width, height: img.height })
      v.setAttribute("aria-label", "Recording of a Baton run: the lead splits a task across four workers, one asks for approval, they report back, and the autonomy dial is switched")
      img.replaceWith(v)
      v.focus()
      a.remove()
    })
  }

  // ── on-page TOC: mark the section being read ──
  const tocLinks = [...document.querySelectorAll(".toc a")]
  if (tocLinks.length) {
    const heads = tocLinks.map((a) => document.getElementById(decodeURIComponent(a.hash.slice(1)))).filter(Boolean)
    let ticking = false
    const update = () => {
      ticking = false
      const line = 120
      let cur = heads[0]
      for (const h of heads) if (h.getBoundingClientRect().top - line <= 0) cur = h
      if (innerHeight + scrollY >= document.body.scrollHeight - 4) cur = heads[heads.length - 1]
      for (const a of tocLinks) a.classList.toggle("on", a.hash === `#${cur?.id}`)
    }
    addEventListener("scroll", () => {
      if (!ticking) {
        ticking = true
        requestAnimationFrame(update)
      }
    }, { passive: true })
    update()
  }

  // ── the score: draw the baton's path once it is on screen ──
  const score = document.querySelector(".score")
  if (score && "IntersectionObserver" in window && matchMedia("(prefers-reduced-motion: no-preference)").matches) {
    score.classList.add("armed")
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        score.classList.add("drawn")
        io.disconnect()
      }
    }, { threshold: 0.4 })
    io.observe(score)
  }

  // ── search ──
  const dlg = document.querySelector("dialog.search")
  if (!dlg) return
  const input = dlg.querySelector("input")
  const list = dlg.querySelector(".search-res")
  let index = null
  let sel = 0
  let hits = []
  const open = () => {
    if (dlg.open) return
    dlg.showModal()
    input.select()
    if (!index)
      fetch("search.json")
        .then((r) => r.json())
        .then((j) => {
          index = j.map((e) => ({ ...e, hl: e.h.toLowerCase(), xl: e.x.toLowerCase(), pl: e.p.toLowerCase() }))
          run()
        })
        .catch(() => {
          list.innerHTML = '<li class="none">Search could not load. Try the sidebar instead.</li>'
        })
  }
  for (const b of document.querySelectorAll("[data-search]")) b.addEventListener("click", open)
  addEventListener("keydown", (e) => {
    const t = e.target
    const typing = t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
    if ((e.key === "/" && !typing) || (e.key === "k" && (e.ctrlKey || e.metaKey))) {
      e.preventDefault()
      open()
    }
  })
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close()
  })
  const escHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
  const mark = (s, terms) => {
    let out = escHtml(s)
    for (const t of terms) out = out.replace(new RegExp(`(${escHtml(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"), "<mark>$1</mark>")
    return out
  }
  function run() {
    const q = input.value.trim().toLowerCase()
    if (!index || !q) {
      list.innerHTML = ""
      hits = []
      return
    }
    const terms = q.split(/\s+/).filter(Boolean)
    hits = index
      .map((e) => {
        let s = 0
        for (const t of terms) {
          const inH = e.hl.includes(t)
          const inX = e.xl.includes(t)
          const inP = e.pl.includes(t)
          if (!inH && !inX && !inP) return null
          s += (inH ? 10 : 0) + (inP ? 4 : 0) + (inX ? 2 : 0) + (e.hl.startsWith(t) ? 4 : 0)
        }
        if (e.hl === q) s += 20
        return { e, s }
      })
      .filter(Boolean)
      .sort((a, b) => b.s - a.s)
      .slice(0, 14)
    sel = 0
    if (!hits.length) {
      list.innerHTML = `<li class="none">Nothing matches “${escHtml(input.value.trim())}”.</li>`
      return
    }
    list.innerHTML = hits
      .map(({ e }, i) => {
        const at = terms.map((t) => e.xl.indexOf(t)).filter((n) => n >= 0)
        const from = at.length ? Math.max(0, Math.min(...at) - 50) : 0
        const snip = (from ? "…" : "") + e.x.slice(from, from + 170)
        return `<li><a href="${e.u}" id="sr-${i}"${i === 0 ? ' class="sel"' : ""}><small>${escHtml(e.p)}</small><b>${mark(e.h, terms)}</b><span>${mark(snip, terms)}</span></a></li>`
      })
      .join("")
  }
  const move = (d) => {
    if (!hits.length) return
    sel = (sel + d + hits.length) % hits.length
    for (const [i, a] of [...list.querySelectorAll("a")].entries()) a.classList.toggle("sel", i === sel)
    list.querySelector(`#sr-${sel}`)?.scrollIntoView({ block: "nearest" })
  }
  input.addEventListener("input", run)
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault()
      move(1)
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      move(-1)
    } else if (e.key === "Enter") {
      e.preventDefault()
      const a = list.querySelector(`#sr-${sel}`)
      if (a) {
        dlg.close()
        location.href = a.href
      }
    }
  })
})()
