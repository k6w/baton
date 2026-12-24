// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * Talking to the daemon: requests, and the live stream that keeps the page current. A lost stream is
 * never the user's job: it retries forever with growing pauses, at once when the network, the tab or
 * the window comes back, and a stream that has gone silent (a laptop that slept) counts as lost.
 */
export function webNet(W) {
  const { doc, S, esc, gate, token, viewOnly } = W
  const headers = () => ({ Authorization: `Bearer ${token}`, "content-type": "application/json", "X-Baton-User": encodeURIComponent(S.me || "web") })
  function api(path, body) {
    if (viewOnly && body) return Promise.reject(new Error("This is a read-only link: you can watch the run, not act on it."))
    return fetch(path, { method: body ? "POST" : "GET", headers: headers(), body: body ? JSON.stringify(body) : undefined }).then(
      (r) =>
        r
          .json()
          .catch(() => ({}))
          .then((j) => {
            if (r.ok) return j
            const e = new Error(j.error || `Baton answered ${r.status}`)
            e.status = r.status
            throw e
          }),
      () => {
        retry()
        const e = new Error("No connection to Baton. Try again once it’s back.")
        e.offline = true
        throw e
      },
    )
  }
  /** Do something and say how it went; undefined when it failed (the toast says why). */
  function act(path, body, ok) {
    return api(path, body).then(
      (r) => {
        if (r && r.ok === false && r.error) {
          W.toast(r.error, "err")
          return undefined
        }
        const msg = typeof ok === "function" ? ok(r) : ok
        if (msg) W.toast(msg)
        return r
      },
      (e) => {
        W.toast(e.message, "err")
      },
    )
  }

  // ── the stream ──
  /** The same items as before stay the same objects, so what was drawn from them can be kept. */
  const texts = new WeakMap()
  const textOf = (it) => {
    let t = texts.get(it)
    if (t === undefined) {
      t = JSON.stringify(it)
      texts.set(it, t)
    }
    return t
  }
  function reuse(old, fresh) {
    if (!old?.length) return fresh
    const by = new Map(old.map((it) => [it.k + it.id, it]))
    return fresh.map((it) => {
      const was = by.get(it.k + it.id)
      return was && textOf(was) === textOf(it) ? was : it
    })
  }
  function take(v, first) {
    const feeds = first ? {} : S.feeds
    for (const k in v.feeds) feeds[k] = reuse(S.feeds[k], v.feeds[k])
    S.feeds = feeds
    S.view = v
    S.skew = v.now - Date.now()
    // watching through a share link: you are who it was made for
    if (v.access) {
      doc.documentElement.classList.add("ro")
      S.me = v.access.name
    }
    // told now, not when the page is drawn (a hidden tab rarely is); a mistake in it is not a lost connection
    try {
      W.news()
    } catch (e) {
      console.error(e)
    }
  }
  let pause = 500
  let timer = 0
  let ctrl = null
  let heard = 0
  let beats = false
  function setConn(c) {
    if (S.conn === c) return
    S.conn = c
    W.drawConn()
  }
  function lost(mine) {
    if (mine !== ctrl) return
    ctrl.abort()
    ctrl = null
    if (S.conn === "live") setConn("offline")
    clearTimeout(timer)
    // a little jitter, so several tabs don't knock together
    timer = setTimeout(connect, pause * (0.8 + Math.random() * 0.4))
    pause = Math.min(pause * 1.7, 10_000)
  }
  /** The network or the tab is back: don't wait for the next try. */
  function retry() {
    if (ctrl && S.conn === "live") {
      if (beats && Date.now() - heard > 22_000) lost(ctrl)
      else return
    }
    // a try that is under way gets its chance
    if (ctrl && Date.now() - heard < 4000) return
    ctrl?.abort()
    ctrl = null
    pause = 500
    clearTimeout(timer)
    connect()
  }
  function ended(res) {
    if (viewOnly) {
      try {
        if (res.status === 401) sessionStorage.removeItem(W.SHARE_KEY)
      } catch (_e) {}
      return res
        .json()
        .catch(() => ({}))
        .then((j) =>
          res.status === 401
            ? gate("This link has ended", "It expired or was revoked. Ask whoever shared it for a new one.")
            : gate("This link is open in too many places", esc(j.error || "Close it somewhere else, or ask for a new link.")),
        )
    }
    // the key stays stored: another Baton may have answered on this port, and a reload tries it again
    gate(
      "This device was signed out",
      "Its access key was revoked or replaced, or another Baton answers here now. Run <b>baton web</b> and scan the QR code to pair it again.",
    )
  }
  // one id per tab: a reconnect replaces its own half-open stream instead of counting as another viewer
  let tab = ""
  try {
    tab = sessionStorage.getItem("baton.tab") || ""
    if (!tab) {
      tab = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")
      sessionStorage.setItem("baton.tab", tab)
    }
  } catch (_e) {}
  let gone = false
  function connect() {
    if (gone) return
    const mine = new AbortController()
    ctrl = mine
    heard = Date.now()
    beats = false
    fetch("/api/stream", { headers: Object.assign(headers(), tab ? { "x-baton-client": tab } : {}), signal: mine.signal })
      .then((res) => {
        if (res.status === 401 || (viewOnly && res.status === 429)) {
          gone = true
          return ended(res)
        }
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        // a fresh connection sends every feed again: they replace the old ones, so the page has caught up
        let first = true
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = ""
        const pump = () =>
          reader.read().then((r) => {
            if (r.done) throw new Error("closed")
            if (mine !== ctrl) return
            heard = Date.now()
            buf += dec.decode(r.value, { stream: true })
            const lines = buf.split("\n")
            buf = lines.pop()
            for (const line of lines) {
              if (!line.trim()) {
                beats = true
                continue
              }
              take(JSON.parse(line), first)
              first = false
              pause = 500
              setConn("live")
              W.draw()
            }
            return pump()
          })
        return pump()
      })
      .catch(() => lost(mine))
  }
  // Baton sends a blank line every 10 s: three missed and the stream is dead, whatever the browser thinks
  setInterval(() => {
    if (ctrl && S.conn === "live" && beats && Date.now() - heard > 30_000) lost(ctrl)
  }, 5000)
  // the last page to close lets a team opened from the desktop go to rest
  window.addEventListener("pagehide", () => {
    if (viewOnly || !tab || S.conn !== "live") return
    fetch("/api/leave", { method: "POST", keepalive: true, headers: Object.assign(headers(), { "x-baton-client": tab }), body: "{}" }).catch(() => {})
  })
  window.addEventListener("online", retry)
  window.addEventListener("focus", retry)
  window.addEventListener("pageshow", retry)
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "visible") retry()
  })
  Object.assign(W, { api, act, connect })
}
