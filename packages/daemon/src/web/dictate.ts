// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * The microphone beside the message box: record in the page, send the sound to Baton as it comes
 * (/api/dictate/live) and write the words at the cursor while they are spoken. With a speech command or endpoint of
 * your own the whole recording goes to /api/dictate when it ends. It never sends a message by itself, and the
 * recording is only ever in memory. The first time it shows what Baton would download and asks. The microphone is
 * let go of the moment recording ends.
 */
export function webDictate(W) {
  const { S, $, doc, esc, icon, api, token, viewOnly } = W
  if (viewOnly) {
    $("mic").hidden = true
    return
  }
  const RATE = 16_000
  /** Runs on the audio thread: hands the page the samples in blocks of 1024. */
  const WORKLET = `registerProcessor("baton-mic", class extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(1024); this.n = 0 }
  process(inputs) {
    const c = inputs[0] && inputs[0][0]
    if (c) for (let i = 0; i < c.length; i++) {
      this.b[this.n++] = c[i]
      if (this.n === this.b.length) { this.port.postMessage(this.b.slice()); this.n = 0 }
    }
    return true
  }
})`

  /** idle · opening (asking for the microphone) · rec · writing */
  let phase = "idle"
  /** What to say in the strip while nothing is going on, and a recording that can be sent again. */
  let said = ""
  let again = null
  /** Dictation isn't installed, by choice: what the strip's Install button opens. */
  let offer = null
  /** The strip says, once per computer, that dictation exists. */
  let news = false
  /** Every start and cancel makes what was under way stale. */
  let gen = 0
  let mic = null
  let upload = null
  let max = 120
  /** Words come while you speak; how they sit in the box; a message waiting for the last of them. */
  let live = false
  let spoken = null
  let then = null
  /** The model is still loading, so no words come yet. */
  let loading = false
  /** Without a new word for this long nobody is dictating any more. */
  const FORGOTTEN_MS = 45_000
  const text = $("text")
  const size = (bytes) => `${Math.max(1, Math.round(bytes / 1e6))} MB`
  const layerOpen = () => !!$("layer").querySelector(".scrim:not(.out)")

  // ── what you see ──
  function paint() {
    const busy = phase === "rec" || phase === "opening"
    const b = $("mic")
    b.classList.toggle("on-air", busy)
    b.classList.toggle("busy", phase === "writing" && live)
    b.disabled = phase === "writing"
    b.setAttribute("aria-pressed", String(busy))
    const label = busy ? "Stop dictating" : "Dictate"
    b.setAttribute("aria-label", label)
    b.title = `${label} (${/Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌥" : "Alt "}V)`
    W.setHTML(b, icon(busy ? "stop" : "mic"))
    const x = (what, name) => `<button class="ib" type="button" data-dict="${what}" aria-label="${name}" title="${name}">${icon("x")}</button>`
    const box = $("dict")
    // while you speak there are only your words, and the button that stops
    const html =
      phase === "rec" && loading
        ? `<span class="spin" aria-hidden="true"></span><p>Loading the speech model. Keep talking, your words are coming.</p>`
        : phase === "writing" && !live
          ? `<span class="spin" aria-hidden="true"></span><p>Writing it down…</p>`
          : phase === "idle" && said
            ? `${icon(news ? "mic" : "alert")}<p>${esc(said)}</p>${again ? `<button class="btn sm" type="button" data-dict="retry">Try again</button>` : ""}${offer ? `<button class="btn sm" type="button" data-dict="install">Install</button>` : ""}${x("dismiss", "Dismiss")}`
            : ""
    W.setHTML(box, html)
    box.hidden = !html
    $("announce").textContent = phase === "rec" ? "Listening" : phase === "writing" ? "Writing it down" : said
  }

  // ── the microphone ──
  /** Let go of everything that records. */
  function release() {
    const m = mic
    mic = null
    if (!m) return
    clearInterval(m.timer)
    clearTimeout(m.slow)
    for (const t of m.stream?.getTracks() || []) {
      t.onended = null
      t.stop()
    }
    if (m.node?.port) m.node.port.onmessage = null
    if (m.node) m.node.onaudioprocess = null
    m.source?.disconnect()
    m.node?.disconnect()
    m.ctx.close().catch(() => {})
  }
  function stop(message = "", retry = null, install = null) {
    gen++
    seen()
    upload?.abort()
    upload = null
    release()
    loading = false
    then = null
    spoken = null
    phase = "idle"
    said = message
    again = retry
    offer = install
    paint()
    // the strip is in the message box, which other pages don't have
    if (message && $("composer").hidden) W.toast(message, "err")
  }
  /** Escape: the words of this recording go too. */
  function cancel() {
    if (spoken) place("")
    stop()
  }
  /** Everything heard so far, over what the last answer put in the box. */
  function place(words) {
    // it takes the place of what was selected, like typing
    if (!spoken && words && text.selectionEnd > text.selectionStart) text.setRangeText("", text.selectionStart, text.selectionEnd, "end")
    const r = W.lib.placeSpeech(spoken, text.value, text.selectionStart, words)
    if (words || spoken) spoken = r.spoken
    if (r.box === text.value) return
    text.value = r.box
    text.setSelectionRange(r.cursor, r.cursor)
    S.hist = -1
    W.grow()
    W.target()
  }

  function seen() {
    if (news) api("/api/dictate/setup", { seen: true }).catch(() => {})
    news = false
  }

  const refusal = (e) =>
    e?.name === "NotAllowedError" || e?.name === "SecurityError"
      ? "The microphone is blocked for this page. Allow it in the browser’s site settings (next to the address), then try again."
      : e?.name === "NotFoundError" || e?.name === "OverconstrainedError"
        ? "No microphone found. Connect one and try again."
        : e?.name === "NotReadableError" || e?.name === "AbortError"
          ? "The microphone couldn’t be opened. Another app may be using it."
          : `Couldn’t record: ${e?.message || e}`

  function start() {
    if ($("composer").hidden || phase !== "idle") return
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      return stop(
        window.isSecureContext
          ? "This browser can’t record audio."
          : "Browsers allow the microphone only over HTTPS, or on the computer running Baton. Run baton web --https there and open the link it shows.",
      )
    const Context = window.AudioContext || window.webkitAudioContext
    if (!Context) return stop("This browser can’t record audio.")
    const my = ++gen
    // made while the click still counts: some browsers won't start audio later
    mic = { ctx: new Context(), chunks: [], samples: 0, start: 0 }
    phase = "opening"
    // on a touch screen, focusing would bring up the keyboard
    if (!window.matchMedia("(pointer: coarse)").matches) text.focus()
    seen()
    offer = null
    said = ""
    again = null
    paint()
    api("/api/dictate").then(
      (s) => {
        if (my !== gen) return
        if (s.state !== "ready") return notReady(s)
        max = s.maxSeconds
        live = !!s.live
        // load the model while you speak
        api("/api/dictate/warm", {}).catch(() => {})
        record(my)
      },
      (e) => my === gen && stop(e.message),
    )
  }

  async function record(my) {
    let stream = null
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      if (my !== gen) {
        for (const t of stream.getTracks()) t.stop()
        return
      }
      const m = mic
      m.stream = stream
      const take = (samples) => {
        if (mic !== m) return
        m.chunks.push(samples)
        m.samples += samples.length
        if (!live && m.samples >= max * m.ctx.sampleRate) finish()
      }
      await m.ctx.resume()
      let node = null
      if (m.ctx.audioWorklet) {
        const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }))
        try {
          await m.ctx.audioWorklet.addModule(url)
          node = new AudioWorkletNode(m.ctx, "baton-mic", { channelCount: 1, channelCountMode: "explicit" })
          node.port.onmessage = (e) => take(e.data)
        } catch (_e) {
          // the older way, below
        } finally {
          URL.revokeObjectURL(url)
        }
      }
      if (my !== gen) return
      if (!node) {
        node = m.ctx.createScriptProcessor(4096, 1, 1)
        // the browser reuses the buffer: keep a copy
        node.onaudioprocess = (e) => take(e.inputBuffer.getChannelData(0).slice())
      }
      m.node = node
      m.source = m.ctx.createMediaStreamSource(stream)
      m.source.connect(node)
      // neither writes to its output, so this plays nothing; some browsers only run nodes that lead somewhere
      node.connect(m.ctx.destination)
      // unplugged, or taken away by the system: what was said so far still counts
      for (const t of stream.getTracks()) t.onended = () => finish()
      m.timer = setInterval(() => $("composer").hidden && (live ? finish() : stop()), 200)
      phase = "rec"
      paint()
      if (live) listen(my, m)
    } catch (e) {
      for (const t of stream?.getTracks() || []) t.stop()
      if (my === gen) stop(refusal(e))
    }
  }

  /**
   * The recording's samples number `from` and on (at most `most`) at 16 kHz, 16 bits, `head` bytes left free before them;
   * each is the average of those it replaces. Chunks before `from` are dropped: `m.start` samples are gone already.
   */
  function pcm16(m, from, most, head) {
    const step = m.ctx.sampleRate / RATE
    while (m.chunks.length && m.start + m.chunks[0].length <= Math.floor(from * step)) m.start += m.chunks.shift().length
    let length = 0
    for (const c of m.chunks) length += c.length
    const all = new Float32Array(length)
    let at = 0
    for (const c of m.chunks) {
      all.set(c, at)
      at += c.length
    }
    const n = Math.max(0, Math.min(Math.floor((m.start + length) / step) - from, most))
    const view = new DataView(new ArrayBuffer(head + n * 2))
    for (let i = 0; i < n; i++) {
      const a = Math.floor((from + i) * step) - m.start
      const b = Math.max(a + 1, Math.floor((from + i + 1) * step) - m.start)
      let sum = 0
      for (let j = a; j < b; j++) sum += all[j]
      view.setInt16(head + i * 2, Math.round(Math.max(-1, Math.min(1, sum / (b - a))) * 32767), true)
    }
    return view
  }

  /** The whole recording as a WAV file. */
  function wav(m) {
    const view = pcm16(m, 0, max * RATE, 44)
    const n = (view.byteLength - 44) / 2
    const ascii = (offset, s) => {
      for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i))
    }
    ascii(0, "RIFF")
    view.setUint32(4, 36 + n * 2, true)
    ascii(8, "WAVEfmt ")
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, 1, true)
    view.setUint32(24, RATE, true)
    view.setUint32(28, RATE * 2, true)
    view.setUint16(32, 2, true)
    view.setUint16(34, 16, true)
    ascii(36, "data")
    view.setUint32(40, n * 2, true)
    return new Uint8Array(view.buffer)
  }

  function finish() {
    if (phase !== "rec") return
    const m = mic
    release()
    if (live) {
      // the loop in listen() sends the rest
      loading = false
      phase = "writing"
      return paint()
    }
    if (m.samples < m.ctx.sampleRate * 0.3) return stop("That was too short to hear anything.")
    send(wav(m))
  }

  const headers = (type) => ({ Authorization: `Bearer ${token}`, "content-type": type, "X-Baton-User": encodeURIComponent(S.me || "web") })
  const wait = (ms) => new Promise((r) => setTimeout(r, ms))

  /** While you speak: send what is new, show what comes back, and again. The next part waits for the answer, so a slow computer never falls behind. */
  async function listen(my, m) {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")
    const call = (at, more, body, signal) =>
      fetch(`/api/dictate/live?id=${id}&at=${at}${more}`, { method: "POST", headers: headers("application/octet-stream"), body, signal })
    let at = 0
    let last = ""
    let news = 0
    let lost = 0
    while (my === gen) {
      const over = phase === "writing"
      const body = pcm16(m, at, RATE * 30, 0)
      const n = body.byteLength / 2
      if (!over && n < RATE / 5) {
        await wait(60)
        continue
      }
      const done = over && n < RATE * 30
      upload = new AbortController()
      // silence is answered at once, also while the model loads: only an answer that takes long says so
      if (!last)
        m.slow = setTimeout(() => {
          if (my !== gen || phase !== "rec" || last) return
          loading = true
          paint()
        }, 1500)
      let r = null
      let j = {}
      try {
        r = await call(at, done ? "&done=1" : "", body, upload.signal)
        j = await r.json()
      } catch (_e) {
        r = null
      }
      if (my !== gen) break
      if (!r) {
        // the same part again: Baton takes nothing twice
        if (++lost > 3) return stop("No connection to Baton. The words it wrote down are in your message.")
        await wait(1000)
        continue
      }
      lost = 0
      if (!r.ok || !j.ok) {
        if (j.reason !== "setup") return stop(j.error || `Baton answered ${r.status}`)
        stop()
        return api("/api/dictate").then(notReady, (e) => stop(e.message))
      }
      at += n
      clearTimeout(m.slow)
      if (loading) {
        loading = false
        paint()
      }
      const words = [j.settled, j.tail].filter(Boolean).join(" ")
      if (words !== last || !news) news = Date.now()
      last = words
      place(words)
      if (done) {
        const send = then
        stop(words || send ? "" : "No words were heard.")
        if (words && $("composer").hidden) W.toast("What you said is in your message.")
        return send?.()
      }
      if (phase === "rec" && Date.now() - news > FORGOTTEN_MS) finish()
    }
    // cancelled: Baton needn't keep the sound
    call(0, "&cancel=1", "", undefined).catch(() => {})
  }

  function send(clip) {
    const my = ++gen
    upload = new AbortController()
    phase = "writing"
    said = ""
    again = null
    paint()
    fetch("/api/dictate", {
      method: "POST",
      headers: headers("audio/wav"),
      body: clip,
      signal: upload.signal,
    }).then(
      async (r) => {
        const j = await r.json().catch(() => ({}))
        if (my !== gen) return
        if (r.ok && j.ok) {
          const send = then
          stop(j.text || send ? "" : "No words were heard.")
          if (j.text) W.insert(j.text)
          if (send) return send()
          if (!j.text) return
          if ($("composer").hidden) W.toast("What you said is in your message.")
        } else if (r.status === 429) stop("Baton is busy writing down other recordings. Try again in a moment.", clip)
        else if (j.reason === "setup") {
          stop()
          api("/api/dictate").then(notReady, (e) => stop(e.message))
        } else stop(j.error || `Baton answered ${r.status}`, r.status >= 500 ? clip : null)
      },
      () => my === gen && stop("No connection to Baton. The recording is kept while this message is here.", clip),
    )
  }

  // ── the first time ──
  function notReady(s) {
    if (s.state === "off") return stop("Dictation is switched off (dictation.enabled).")
    if (s.state === "unsupported") return stop(s.error || "Dictation has no speech engine for this computer.")
    if (!s.canSetup) return stop(s.why || "Dictation is being downloaded on the computer running Baton. Try again when it’s there.")
    // they said no once: the download is offered only when they ask for it
    if (s.declined) return stop("Voice dictation isn’t installed.", null, s)
    stop()
    setup(s)
  }

  function setup(first) {
    const sc = W.layer(
      `<div class="dlg dl" role="dialog" aria-modal="true" aria-labelledby="dl-t"><h2 id="dl-t">Set up dictation</h2><div id="dl-body"></div></div>`,
    )
    let chosen = ""
    let loading = false
    const draw = (s) => {
      const body = $("dl-body")
      if (s.progress) {
        const { done, total } = s.progress
        const share = total ? Math.min(1, done / total) : 0
        if (!loading) {
          loading = true
          body.innerHTML = `<p>Downloading ${esc(s.model?.title || "the speech model")}. You can close this; it goes on.</p><div class="dl-bar" id="dl-bar" role="progressbar" aria-label="Download" aria-valuemin="0" aria-valuemax="100"><i id="dl-fill"></i></div><p class="num faint" id="dl-n"></p><div class="acts"><button class="btn" type="button" data-x>Close</button><button class="btn quiet" type="button" data-dl="stop">Stop download</button></div>`
          sc.querySelector("[data-x]")?.focus()
        }
        $("dl-bar").setAttribute("aria-valuenow", String(Math.round(share * 100)))
        $("dl-fill").style.transform = `scaleX(${share.toFixed(3)})`
        $("dl-n").textContent = `${size(done)} of ${size(total)}`
        return
      }
      loading = false
      const o = s.offer
      if (!chosen || !o.models.some((m) => m.id === chosen)) chosen = o.models.some((m) => m.id === s.model?.id) ? s.model.id : o.models[0].id
      body.innerHTML =
        `<p>Speech is turned into text on the computer running Baton; your voice doesn’t leave your own devices. It needs a one-time download first.</p>` +
        (s.error ? `<p class="dl-err" role="alert">${esc(s.error)}</p>` : "") +
        `<fieldset><legend>Model</legend>${o.models
          .map(
            (m) =>
              `<label class="dl-m"><input type="radio" name="dl-model" value="${esc(m.id)}"${m.id === chosen ? " checked" : ""}><span><b>${esc(m.title)}</b><span class="num">${m.bytes ? `about ${size(m.bytes)}` : "already downloaded"}</span><small>${esc(m.blurb)}</small><small>Licence ${esc(m.license)} · from ${esc(m.hosts.join(" and ") || "this computer")}</small></span></label>`,
          )
          .join("")}</fieldset>` +
        `<p class="dl-fine">Engine: ${esc(o.engine.name)} (${esc(o.engine.license)}), <a href="${esc(o.engine.source)}" target="_blank" rel="noreferrer">${esc(o.engine.source.replace(/^https:\/\//, ""))}</a>. Sizes include it. Kept in ${esc(o.dir)}.</p>` +
        `<div class="acts"><button class="btn pri" type="button" data-dl="get">Download</button><button class="btn" type="button" data-x>Not now</button></div>`
      // in the dialog, on something Enter does nothing to: not on the message box behind it
      sc.querySelector("input:checked")?.focus()
    }
    const update = (s) => {
      if (!sc.isConnected) return
      if (s.state === "ready" && !s.progress) {
        W.closeLayer()
        return W.toast("Dictation is ready. Press the microphone to start.")
      }
      draw(s)
      if (s.progress) setTimeout(() => sc.isConnected && api("/api/dictate").then(update, failed), 1000)
    }
    const failed = (e) => {
      W.closeLayer()
      W.toast(e.message, "err")
    }
    sc.addEventListener("change", (e) => {
      if (e.target.name === "dl-model") chosen = e.target.value
    })
    sc.addEventListener("click", (e) => {
      const what = e.target.closest("[data-dl]")?.dataset.dl
      if (what === "get") api("/api/dictate/setup", { consent: true, model: chosen }).then(update, failed)
      if (what === "stop") api("/api/dictate/setup", { cancel: true }).then(() => {}, failed)
    })
    update(first)
  }

  // ── controls ──
  const toggle = () => {
    if (phase === "rec") return finish()
    if (phase === "opening") return stop()
    start()
  }
  // the box keeps the focus and its cursor
  $("mic").addEventListener("mousedown", (e) => e.preventDefault())
  $("mic").addEventListener("click", toggle)
  $("dict").addEventListener("click", (e) => {
    const what = e.target.closest("[data-dict]")?.dataset.dict
    if (what === "retry" && again) send(again)
    else if (what === "install" && offer) {
      const s = offer
      stop()
      setup(s)
    } else if (what) stop()
  })
  // ahead of the other handlers: Escape cancels before it closes anything behind
  doc.addEventListener(
    "keydown",
    (e) => {
      if (layerOpen()) return
      if (e.key === "F8" || (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyV")) {
        if ($("composer").hidden || e.repeat) return
        // typing in another field (your own words for a question): the words would land elsewhere
        const at = doc.activeElement
        if (phase === "idle" && at !== $("text") && /^(INPUT|TEXTAREA|SELECT)$/.test(at?.tagName)) return
        e.preventDefault()
        toggle()
      } else if (e.key === "Escape" && phase !== "idle" && !S.sugg && !$("composer").hidden) {
        e.preventDefault()
        e.stopPropagation()
        cancel()
      }
    },
    true,
  )
  const hidden = () => {
    if (phase === "rec" && live) finish()
    else if (phase === "rec" || phase === "opening") stop("Recording stopped when the page was hidden. Nothing was kept.")
  }
  doc.addEventListener("visibilitychange", () => doc.visibilityState === "hidden" && hidden())
  window.addEventListener("pagehide", () => news || stop())

  /** Enter or Send while the microphone is on: the last words first, then `send`. False when nothing is going on. */
  W.afterDictation = (send) => {
    if (phase === "opening") stop()
    if (phase !== "rec" && phase !== "writing") return false
    then = send
    finish()
    return true
  }

  paint()
  // Another view: the microphone closes. A recording being written down goes on (the box is the same everywhere),
  // and one kept to send again stays.
  W.leaveDictation = () => {
    // a message waiting for its last words was meant for the conversation you leave: it stays in the box
    then = null
    if (phase === "rec" && live) finish()
    else if (phase === "rec" || phase === "opening" || (phase === "idle" && !again && !news)) stop()
  }

  // after an update, or an install that didn't ask
  api("/api/dictate").then(
    (s) => {
      if (!s.news || !s.canSetup || phase !== "idle" || said) return
      const bytes = s.offer?.models.find((m) => m.id === s.model?.id)?.bytes
      news = true
      offer = s
      said = `New: speak your messages instead of typing them. It runs on this computer${bytes ? ` and needs a ${size(bytes)} download` : ""}.`
      paint()
    },
    () => {},
  )
}
