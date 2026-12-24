// @ts-nocheck — browser code: embedded in the page with toString(), see ./client.ts
/**
 * The microphone beside the message box: record in the page, send one 16 kHz mono WAV to /api/dictate and put
 * the text at the cursor. It never sends a message, and the recording is only ever in memory. The first time it
 * shows what Baton would download and asks. The microphone is let go of the moment recording ends.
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

  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`
  const size = (bytes) => `${Math.max(1, Math.round(bytes / 1e6))} MB`
  const layerOpen = () => !!$("layer").querySelector(".scrim:not(.out)")

  // ── what you see ──
  function paint() {
    const busy = phase === "rec" || phase === "opening"
    const b = $("mic")
    b.classList.toggle("on-air", busy)
    b.disabled = phase === "writing"
    b.setAttribute("aria-pressed", String(busy))
    const label = busy ? "Stop recording" : "Dictate"
    b.setAttribute("aria-label", label)
    b.title = `${label} (${/Mac|iPhone|iPad/.test(navigator.platform || "") ? "⌥" : "Alt "}V)`
    W.setHTML(b, icon(busy ? "stop" : "mic"))
    const x = (what, name) => `<button class="ib" type="button" data-dict="${what}" aria-label="${name}" title="${name}">${icon("x")}</button>`
    const box = $("dict")
    box.hidden = phase === "idle" && !said
    // not through setHTML: the meter and the clock change in place
    box.innerHTML =
      phase === "opening"
        ? `<span class="spin" aria-hidden="true"></span><p>Opening the microphone…</p>${x("cancel", "Cancel")}`
        : phase === "rec"
          ? `<span class="dict-dot" aria-hidden="true"></span><b>Recording</b><span class="dict-meter" aria-hidden="true"><i id="dict-l"></i></span><span class="num" id="dict-t">0:00 / ${clock(max)}</span>${x("cancel", "Cancel recording (Esc)")}`
          : phase === "writing"
            ? `<span class="spin" aria-hidden="true"></span><p>Writing it down…</p>${x("cancel", "Cancel (Esc)")}`
            : said
              ? `${icon(news ? "mic" : "alert")}<p>${esc(said)}</p>${again ? `<button class="btn sm" type="button" data-dict="retry">Try again</button>` : ""}${offer ? `<button class="btn sm" type="button" data-dict="install">Install</button>` : ""}${x("dismiss", "Dismiss")}`
              : ""
    $("announce").textContent = phase === "rec" ? "Recording" : phase === "writing" ? "Writing it down" : said
  }

  // ── the microphone ──
  /** Let go of everything that records. */
  function release() {
    const m = mic
    mic = null
    if (!m) return
    clearInterval(m.timer)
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
    phase = "idle"
    said = message
    again = retry
    offer = install
    paint()
    // the strip is in the message box, which other pages don't have
    if (message && $("composer").hidden) W.toast(message, "err")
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
    mic = { ctx: new Context(), chunks: [], samples: 0 }
    phase = "opening"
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
        let sum = 0
        for (const v of samples) sum += v * v
        $("dict-l").style.transform = `scaleX(${Math.min(1, Math.sqrt(Math.sqrt(sum / samples.length)) * 1.8).toFixed(2)})`
        if (m.samples >= max * m.ctx.sampleRate) finish()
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
      const t0 = Date.now()
      m.timer = setInterval(() => {
        const s = (Date.now() - t0) / 1000
        if ($("composer").hidden) return stop()
        if (s >= max) return finish()
        $("dict-t").textContent = `${clock(s)} / ${clock(max)}`
      }, 200)
      phase = "rec"
      paint()
    } catch (e) {
      for (const t of stream?.getTracks() || []) t.stop()
      if (my === gen) stop(refusal(e))
    }
  }

  /** The samples at 16 kHz as a mono 16-bit WAV; each output sample is the average of those it replaces. */
  function wav(chunks, rate) {
    let length = 0
    for (const c of chunks) length += c.length
    const all = new Float32Array(length)
    let at = 0
    for (const c of chunks) {
      all.set(c, at)
      at += c.length
    }
    const step = rate / RATE
    const n = Math.min(Math.floor(length / step), max * RATE)
    const view = new DataView(new ArrayBuffer(44 + n * 2))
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
    for (let i = 0; i < n; i++) {
      const from = Math.floor(i * step)
      const to = Math.max(from + 1, Math.floor((i + 1) * step))
      let sum = 0
      for (let j = from; j < to; j++) sum += all[j]
      view.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, sum / (to - from))) * 32767), true)
    }
    return new Uint8Array(view.buffer)
  }

  function finish() {
    if (phase !== "rec") return
    const { chunks, samples, ctx } = mic
    release()
    if (samples < ctx.sampleRate * 0.3) return stop("That was too short to hear anything.")
    send(wav(chunks, ctx.sampleRate))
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
      headers: { Authorization: `Bearer ${token}`, "content-type": "audio/wav", "X-Baton-User": encodeURIComponent(S.me || "web") },
      body: clip,
      signal: upload.signal,
    }).then(
      async (r) => {
        const j = await r.json().catch(() => ({}))
        if (my !== gen) return
        if (r.ok && j.ok) {
          stop(j.text ? "" : "No words were heard.")
          if (!j.text) return
          W.insert(j.text)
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
        stop()
      }
    },
    true,
  )
  const hidden = () => {
    if (phase === "rec" || phase === "opening") stop("Recording stopped when the page was hidden. Nothing was kept.")
  }
  doc.addEventListener("visibilitychange", () => doc.visibilityState === "hidden" && hidden())
  window.addEventListener("pagehide", () => news || stop())

  paint()
  // Another view: the microphone closes. A recording being written down goes on (the box is the same everywhere),
  // and one kept to send again stays.
  W.leaveDictation = () => {
    if (phase === "rec" || phase === "opening" || (phase === "idle" && !again && !news)) stop()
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
