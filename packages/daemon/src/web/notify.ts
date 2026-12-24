// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * What the page says when you aren't looking at it: a count in the tab's title and on its icon, and, once you
 * turn them on, notifications from the browser when an agent needs you or the team has finished. Never a sound.
 * Runs with every update from Baton, not when the page is drawn: a hidden tab is drawn rarely.
 */
export function webNotify(W) {
  const { S, $, doc, store, plural } = W
  const FINISHED_MS = 4000

  // ── the tab ──
  const plain = $("fav")?.getAttribute?.("href") || ""
  let shown = 0
  /** The logo with an orange disc on its corner; the number is in the title beside it. */
  function favicon(n) {
    if (n === shown || !plain) return
    shown = n
    const svg = decodeURIComponent(plain.slice(plain.indexOf(",") + 1))
    const href = n
      ? `data:image/svg+xml,${encodeURIComponent(svg.replace(/<\/svg>\s*$/, '<circle cx="23" cy="23" r="9" fill="#000"/><circle cx="23" cy="23" r="7" fill="#ff7a1a"/></svg>'))}`
      : plain
    // a new element: some browsers keep the old picture when only the address changes
    const old = $("fav")
    const link = old.cloneNode()
    link.setAttribute("href", href)
    old.replaceWith(link)
    // installed as an app: the number on its icon
    const badge = n ? navigator.setAppBadge?.(n) : navigator.clearAppBadge?.()
    badge?.catch?.(() => {})
  }
  function tab() {
    const n = W.needs()
    const title = `${n ? `(${n}) ` : ""}${[S.view.title, S.view.project, "Baton"].filter(Boolean).join(" · ")}`
    if (doc.title !== title) doc.title = title
    favicon(n)
  }

  // ── notifications ──
  const can = () => typeof Notification === "function" && window.isSecureContext
  const on = () => !W.viewOnly && can() && store.get("notify") === true && Notification.permission === "granted"
  /** Why this browser can't, when it can't. */
  const notifyWhy = () => {
    if (!window.isSecureContext) return "Needs a secure page: open it on this computer, or with baton web --https."
    if (typeof Notification !== "function") return "This browser has no notifications for web pages."
    return Notification.permission === "denied" ? "Blocked for this page. Allow them in the browser’s site settings." : ""
  }
  const showing = new Set()
  function show(title, body, tag, go) {
    // the tag is the same in every tab of this project: they replace each other's instead of adding up
    const n = new Notification(title, { body, tag: `baton:${S.view?.project || ""}:${tag}`, icon: "/assets/app/icon-192.png", silent: true })
    showing.add(n)
    n.onclose = () => showing.delete(n)
    n.onclick = () => {
      window.focus()
      go()
      n.close()
    }
  }
  function tell(...args) {
    try {
      show(...args)
    } catch (_e) {
      // allowed, but not from a page (Android's Chrome): nothing to show it with
    }
  }
  /** Turned on by you: only then does the browser ask. */
  function notifyToggle() {
    if (store.get("notify") === true && on()) {
      store.set("notify", false)
      return W.render()
    }
    const why = notifyWhy()
    if (why) return W.toast(why, "err")
    return Notification.requestPermission().then((p) => {
      if (p !== "granted") {
        W.toast("The browser didn’t allow notifications, so they stay off.", "err")
        return W.render()
      }
      try {
        show("Notifications are on", "Baton tells you when an agent needs you or the team is done, while this tab is in the background.", "on", () => {})
        store.set("notify", true)
      } catch (_e) {
        W.toast("This browser doesn’t let a page show notifications.", "err")
      }
      W.render()
    })
  }

  // ── what is news ──
  const ASK = {
    question: "has a question",
    approval: "needs your approval",
    plan: "proposes a plan",
    spec: "proposes a spec",
    failed: "failed",
    conflict: "has a conflict",
    merge: "couldn’t merge",
    budget: "reached the budget",
    stalled: "looks stalled",
    looping: "is going in circles",
    scope: "went outside its files",
  }
  const keyOf = (a) => a.requestId || `${a.kind}:${a.agentId || ""}:${a.title}`
  /** What waits for you already, so only new things are told. */
  let known = null
  let run = ""
  let busy = false
  let timer = 0
  const away = () => doc.visibilityState !== "visible"
  const working = () => W.agentsAll().some((a) => W.stateOf(a).s === "work") || (S.view.pending || []).length > 0
  function news() {
    if (!S.view) return
    tab()
    const list = W.inbox()
      .map((x) => x.a)
      .filter((a) => ASK[a.kind])
    const fresh = known ? list.filter((a) => !known.has(keyOf(a))) : []
    known = new Set(list.map(keyOf))
    // another chat was opened: what it brings along is not news
    const lead = S.view.lead?.id || ""
    if (run && lead && run !== lead) {
      run = lead
      busy = working()
      // nor is the end of the one you left
      clearTimeout(timer)
      timer = 0
      return
    }
    run = lead || run
    if (fresh.length && away() && on()) {
      const a = fresh[0]
      const who = a.agentId ? W.nameOf(W.agentById(a.agentId) || { name: a.agent }) : a.agent || "The lead"
      if (fresh.length > 1) tell(`${plural(fresh.length, "thing")} need you`, S.view.title || S.view.project || "", "needs", () => W.go("inbox"))
      else tell(`${who} ${ASK[a.kind]}`, (a.questions?.[0]?.question || a.detail || a.title || "").slice(0, 160), keyOf(a), () => W.go("inbox"))
    }
    if (working()) {
      busy = true
      clearTimeout(timer)
      timer = 0
      return
    }
    // finished: nobody works, nothing waits for an answer, and it stays that way (the lead pauses between turns)
    if (!busy || timer || list.some((a) => ["question", "approval", "plan", "spec"].includes(a.kind))) return
    timer = setTimeout(() => {
      timer = 0
      if (!S.view || working()) return
      busy = false
      if (!away() || !on()) return
      const ready = W.withChanges().length
      tell("The team is done", [S.view.title, ready ? `${plural(ready, "agent")} with work to merge` : ""].filter(Boolean).join(". "), "done", () =>
        ready ? W.go("changes") : W.go("lead"),
      )
    }, FINISHED_MS)
  }
  doc.addEventListener("visibilitychange", () => {
    if (away()) return
    // you're here: what they said is on the page
    for (const n of showing) n.close()
    showing.clear()
  })

  // ── a window of its own ──
  let install = null
  window.addEventListener("beforeinstallprompt", (e) => {
    install = e
    if (S.view) W.render()
  })
  window.addEventListener("appinstalled", () => {
    install = null
    if (S.view) W.render()
  })
  const canInstall = () => !!install && !W.viewOnly
  function installApp() {
    const e = install
    if (!e) return
    install = null
    e.prompt()
    return e.userChoice.then(
      () => W.render(),
      () => W.render(),
    )
  }

  Object.assign(W, { news, tab, notifyOn: on, notifyWhy, notifyToggle, canInstall, installApp })
}
