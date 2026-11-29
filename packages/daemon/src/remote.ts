/**
 * Remote access: a small web app served by the daemon so you can follow a run and answer it from
 * a phone or another machine — the inbox (approve / deny), the lead's thread, every agent's
 * activity, a task input, the autonomy dial, merge and interrupt.
 *
 * Off until started (`baton web`, `/web`). Bound to 127.0.0.1 unless `lan` is asked for. A phone pairs
 * by scanning a QR code with a one-time code (in the URL fragment, which browsers never send to servers)
 * and gets its own token (`Authorization: Bearer …`), revocable on its own; the older shared link token
 * still works until revoked ("legacy link"). Whatever the token, the API is a fixed allowlist and slash
 * commands are limited to `[remote] commands` (remote-allow.ts). One-tap approve/deny links in
 * notifications use per-request HMAC signatures instead, so no token leaves the machine.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { hostname, networkInterfaces } from "node:os"
import { join } from "node:path"
import { digest, digestText, redactSecrets, stateDir } from "@batonsh/kernel"
import type { WrongProjectView } from "@batonsh/protocol"
import qrcode from "qrcode-generator"
import { hostAllowed, hostOf, misdirected } from "./host-guard.ts"
import { handleInput } from "./input.ts"
import { ignoreProjectWarning, moveSession, projectWarning } from "./move.ts"
import { pickOption } from "./policy.ts"
import { remoteAutonomyRefusal, remoteInputRefusal } from "./remote-allow.ts"
import { type Caller, type DeviceInfo, deviceName, deviceStore } from "./remote-devices.ts"
import { projectFiles } from "./remote-files.ts"
import { REMOTE_PAGE } from "./remote-page.ts"
import { sleepNow } from "./resources.ts"
import type { Runtime } from "./runtime.ts"
import { buildView, memoryPanel, type WebView } from "./web-view.ts"

export interface RemoteServer {
  url: string
  /** URL with the access token in the fragment — what you open / scan. */
  openUrl: string
  /** The same for every LAN address when bound to all interfaces. */
  lanUrls: string[]
  port: number
  lan: boolean
  /** Served over HTTPS with Baton's self-signed certificate. */
  tls: boolean
  /** SHA-256 fingerprint of that certificate (to check on the phone). */
  fingerprint?: string
  /** Published through `tailscale serve` (https://<machine>.<tailnet>.ts.net). */
  publicUrl?: string
  stop(): void
}

/** A one-time pairing link for a new device: what the QR code carries. */
export interface Pairing {
  pairUrl: string
  pairCode: string
  pairExpiresAt: number
}

interface Secrets {
  /** The shared link token ("legacy link"): works for whoever holds it until revoked or rotated. */
  token: string
  secret: string
  legacyRevoked?: boolean
}

const remoteDir = () => join(stateDir(), "remote")
const secretsFile = (projectRoot: string) => join(remoteDir(), `${createHash("sha1").update(projectRoot).digest("hex").slice(0, 16)}.json`)

function writeSecrets(projectRoot: string, s: Secrets): void {
  mkdirSync(remoteDir(), { recursive: true, mode: 0o700 })
  writeFileSync(secretsFile(projectRoot), JSON.stringify(s), { mode: 0o600 })
}

/** Token + signing secret per project, kept across restarts so bookmarks keep working. `rotate` also re-enables a revoked link. */
export function remoteSecrets(projectRoot: string, rotate = false): Secrets {
  const file = secretsFile(projectRoot)
  let old: Partial<Secrets> = {}
  if (existsSync(file)) {
    try {
      old = JSON.parse(readFileSync(file, "utf8")) as Secrets
      if (!rotate && old.token && old.secret) return old as Secrets
    } catch {}
  }
  // rotating replaces the link token only: the signing secret keeps one-tap links already sent working
  const s: Secrets = { token: randomBytes(24).toString("base64url"), secret: old.secret || randomBytes(32).toString("base64url") }
  writeSecrets(projectRoot, s)
  return s
}

/** Turn the shared link token off (paired devices keep working). `baton web --rotate` makes a new one. */
export function revokeLegacy(projectRoot: string): void {
  writeSecrets(projectRoot, { ...remoteSecrets(projectRoot), legacyRevoked: true })
  closeStreams(projectRoot, "legacy")
}

export interface DeviceList {
  devices: DeviceInfo[]
  /** Whether the shared link token still works. */
  legacy: boolean
}

export function remoteDevices(projectRoot: string): DeviceList {
  return { devices: deviceStore(projectRoot).list(), legacy: !remoteSecrets(projectRoot).legacyRevoked }
}

/** Sign a device out (`legacy`: the shared link; `all`: every device and the shared link). */
export function revokeRemote(projectRoot: string, what: { deviceId?: string; all?: boolean; legacy?: boolean }): { ok: boolean; revoked: number } {
  const store = deviceStore(projectRoot)
  let revoked = 0
  if (what.all) {
    for (const d of store.list()) closeStreams(projectRoot, d.id)
    revoked += store.revokeAll()
  } else if (what.deviceId && store.revoke(what.deviceId)) {
    closeStreams(projectRoot, what.deviceId)
    revoked++
  }
  if ((what.all || what.legacy) && !remoteSecrets(projectRoot).legacyRevoked) {
    revokeLegacy(projectRoot)
    revoked++
  }
  return { ok: revoked > 0, revoked }
}

export function renameDevice(projectRoot: string, deviceId: string, name: string): { ok: boolean } {
  return { ok: deviceStore(projectRoot).rename(deviceId, name) }
}

/** Open streams per caller, so a revoked device is cut off at once (not just on its next request). */
const streams = new Map<string, Set<() => void>>()
function closeStreams(projectRoot: string, caller: string): void {
  for (const close of [...(streams.get(`${projectRoot}|${caller}`) ?? [])]) close()
}
const callerId = (c: Caller) => (c.kind === "device" ? c.device.id : "legacy")

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export function signAction(secret: string, agentId: string, requestId: string, decision: "allow" | "deny"): string {
  return createHmac("sha256", secret).update(`${agentId}|${requestId}|${decision}`).digest("base64url").slice(0, 32)
}

/** IPv4 addresses other devices on the network can reach. */
export function lanAddresses(): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.push(a.address)
  return out
}

/** A QR code drawn with half blocks (two modules per character row), quiet zone included. */
export function qrLines(text: string): string[] {
  const q = qrcode(0, "M")
  q.addData(text)
  q.make()
  const n = q.getModuleCount()
  const dark = (r: number, c: number) => r >= 0 && c >= 0 && r < n && c < n && q.isDark(r, c)
  const lines: string[] = []
  for (let r = -2; r < n + 2; r += 2) {
    let line = ""
    for (let c = -2; c < n + 2; c++) {
      const top = dark(r, c)
      const bottom = dark(r + 1, c)
      // light modules are drawn (█), dark ones left empty: scanners want dark-on-light
      line += top && bottom ? " " : top ? "▄" : bottom ? "▀" : "█"
    }
    lines.push(line)
  }
  return lines
}

// ───────────────────────────── view model ─────────────────────────────

/** The whole view (every feed): GET /api/view. The stream sends feeds only when they change. */
export function remoteView(
  rt: Runtime,
  opts: { sent?: Map<string, number>; versions?: Map<string, number> } = {},
): WebView & { wrongProject?: WrongProjectView } {
  const wrongProject = projectWarning(rt)
  return { ...buildView(rt.state, { projectRoot: rt.projectRoot, ...opts }), ...(wrongProject ? { wrongProject } : {}) }
}

/** The run's digest since `since` for the web view: every text redacted (it can quote agents' results). */
export function remoteDigest(rt: Runtime, since: number) {
  const g = digest(rt.store.query({ runId: rt.runId }), since, Date.now())
  const r = (t: string) => redactSecrets(t).text
  const items = <T extends { detail?: string }>(xs: T[]) => xs.map((x) => (x.detail ? { ...x, detail: r(x.detail) } : x))
  return {
    digest: {
      ...g,
      headline: r(g.headline),
      merged: items(g.merged),
      failed: items(g.failed),
      completed: items(g.completed),
      reviews: items(g.reviews),
      spawned: items(g.spawned),
      exited: items(g.exited),
      questionsWaiting: items(g.questionsWaiting),
      approvalsWaiting: items(g.approvalsWaiting),
    },
    text: r(digestText(g)),
  }
}

// ───────────────────────────── server ─────────────────────────────

const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } })

/**
 * A self-signed certificate for the web view (P-256, ~2 years), covering localhost, this machine's
 * name and its LAN addresses; regenerated when those change. Needs `openssl` (LibreSSL works).
 */
export function remoteCertificate(projectRoot: string): { cert: string; key: string; fingerprint: string } {
  const dir = join(stateDir(), "remote")
  const base = join(dir, createHash("sha1").update(projectRoot).digest("hex").slice(0, 16))
  const names = [
    "DNS:localhost",
    `DNS:${hostname()}`,
    ...(hostname().endsWith(".local") ? [] : [`DNS:${hostname()}.local`]),
    "IP:127.0.0.1",
    ...lanAddresses().map((a) => `IP:${a}`),
  ]
  const san = names.join(",")
  const want = `${base}.san`
  if (!existsSync(`${base}.cert.pem`) || !existsSync(want) || readFileSync(want, "utf8") !== san) {
    if (!Bun.which("openssl")) throw new Error("HTTPS needs openssl to create a certificate (or use --tailscale)")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const r = Bun.spawnSync(
      [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        // a named curve, not explicit parameters: BoringSSL (Bun's TLS) rejects the latter
        "-pkeyopt",
        "ec_param_enc:named_curve",
        "-nodes",
        "-keyout",
        `${base}.key.pem`,
        "-out",
        `${base}.cert.pem`,
        "-days",
        "825",
        "-subj",
        "/CN=Baton web view",
        "-addext",
        `subjectAltName=${san}`,
      ],
      { windowsHide: true, stdout: "ignore", stderr: "pipe" },
    )
    if (r.exitCode !== 0) throw new Error(`openssl failed: ${r.stderr.toString().trim().split("\n").at(-1)}`)
    chmodSync(`${base}.key.pem`, 0o600)
    writeFileSync(want, san)
  }
  const cert = readFileSync(`${base}.cert.pem`, "utf8")
  const der = Buffer.from(cert.replace(/-----[^-]+-----|\s/g, ""), "base64")
  const fingerprint = (createHash("sha256").update(der).digest("hex").match(/../g) ?? []).join(":").toUpperCase()
  return { cert, key: readFileSync(`${base}.key.pem`, "utf8"), fingerprint }
}

/** `tailscale serve` the web view on this machine's tailnet name (real HTTPS certificate). */
export function tailscaleServe(port: number): string {
  if (!Bun.which("tailscale")) throw new Error("tailscale isn't installed (https://tailscale.com/download)")
  const st = Bun.spawnSync(["tailscale", "status", "--json"], { windowsHide: true, stdout: "pipe", stderr: "pipe" })
  if (st.exitCode !== 0) throw new Error(`tailscale isn't running: ${st.stderr.toString().trim()}`)
  const dns = (JSON.parse(st.stdout.toString()) as { Self?: { DNSName?: string } }).Self?.DNSName?.replace(/\.$/, "")
  if (!dns) throw new Error("tailscale reports no DNS name for this machine (enable MagicDNS)")
  const r = Bun.spawnSync(["tailscale", "serve", "--bg", `http://127.0.0.1:${port}`], { windowsHide: true, stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(`tailscale serve failed: ${r.stderr.toString().trim() || r.stdout.toString().trim()}`)
  return `https://${dns}`
}

export function tailscaleUnserve(): void {
  if (Bun.which("tailscale")) Bun.spawnSync(["tailscale", "serve", "--https=443", "off"], { windowsHide: true, stdout: "ignore", stderr: "ignore" })
}

export function startRemoteServer(rt: Runtime, opts: { lan?: boolean; port?: number; tls?: boolean } = {}): RemoteServer {
  const certificate = opts.tls ? remoteCertificate(rt.projectRoot) : undefined
  const { secret } = remoteSecrets(rt.projectRoot)
  const devices = deviceStore(rt.projectRoot)
  const authed = (req: Request, url: URL): Caller | undefined => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]
    const t = bearer ?? url.searchParams.get("t") ?? ""
    if (!t) return undefined
    const device = devices.check(t)
    if (device) return { kind: "device", device }
    // read each time: revoking or rotating the link applies to a running server
    const s = remoteSecrets(rt.projectRoot)
    return !s.legacyRevoked && same(t, s.token) ? { kind: "legacy" } : undefined
  }
  const respond = async (agentId: string, requestId: string, decision: "allow" | "deny" | string, who?: string) => {
    const p = rt.state.approvals.get(requestId)
    if (!p || p.agentId !== agentId) return false
    const opt = decision === "allow" || decision === "deny" ? pickOption(p.options, decision) : p.options.find((o) => o.optionId === decision)
    await rt.resolvePermission(agentId, requestId, opt?.optionId ?? null, "user", who)
    return true
  }
  const server = Bun.serve({
    hostname: opts.lan ? "0.0.0.0" : "127.0.0.1",
    port: opts.port ?? 0,
    idleTimeout: 0,
    ...(certificate ? { tls: { cert: certificate.cert, key: certificate.key } } : {}),
    async fetch(req, srv) {
      // DNS rebinding: tailnet names (*.ts.net) are Tailscale's DNS, not an attacker's
      const host = hostOf(req.headers.get("host"))
      if (!host.endsWith(".ts.net") && !hostAllowed(host, rt.config.remote.public_url ? [rt.config.remote.public_url] : [])) return misdirected()
      const url = new URL(req.url)
      const path = url.pathname
      if (req.method === "GET" && (path === "/" || path === "/index.html"))
        return new Response(REMOTE_PAGE, {
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
        })
      // one-tap approve / deny from a notification: signed per request, no token needed
      const act = /^\/act\/([\w-]+)\/([\w-]+)\/(allow|deny)$/.exec(path)
      if (act) {
        const [, agentId, requestId, decision] = act as unknown as [string, string, string, "allow" | "deny"]
        if (!same(url.searchParams.get("sig") ?? "", signAction(secret, agentId, requestId, decision))) return new Response("bad signature", { status: 403 })
        // GET only shows a confirm button: link previews (Slack, chat apps) fetch URLs and must not approve anything
        if (req.method === "GET") {
          const p = rt.state.approvals.get(requestId)
          const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c)
          // the whole command (the title is cut to one line), so what you approve is what runs
          const cmd = p?.command
            ? `<pre style="white-space:pre-wrap;word-break:break-all;background:#0001;padding:.6em">${esc(p.command)}</pre>${p.cwd ? `<p style="opacity:.7">in ${esc(p.cwd)}</p>` : ""}`
            : ""
          const page = p
            ? `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:16px system-ui;margin:2em;max-width:36em"><p>${esc(rt.state.agents.get(agentId)?.name ?? "agent")} asks:</p><h3>${esc(p.title)}</h3>${cmd}<form method="post"><button style="font:inherit;padding:.6em 1.4em">${decision === "allow" ? "Allow" : "Deny"}</button></form>`
            : "<!doctype html><p>Already answered.</p>"
          return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "referrer-policy": "no-referrer" } })
        }
        if (req.method !== "POST") return new Response(null, { status: 405 })
        const ok = await respond(agentId, requestId, decision)
        return new Response(ok ? `${decision === "allow" ? "Allowed" : "Denied"} ✓` : "Already answered", {
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      }
      if (!path.startsWith("/api/")) return new Response("not found", { status: 404 })
      // a scanned QR code: trade the one-time code for this device's own token
      if (path === "/api/pair") {
        if (req.method !== "POST") return json({ error: "method not allowed" }, 405)
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
        const name = typeof body.name === "string" && body.name.trim() ? body.name : deviceName(req.headers.get("user-agent"))
        const from = srv.requestIP(req)?.address ?? ""
        if (devices.pairBlocked(from)) return json({ error: "Too many wrong pairing codes from this device. Try again later." }, 429)
        const paired = devices.pair(String(body.code ?? ""), name, from)
        if (!paired) return json({ error: "This pairing code is wrong, used or expired. Show a new one with baton web (or /web)." }, 403)
        rt.emit({ type: "log", data: { level: "info", message: `web view: paired ${paired.device.name}` } })
        return json(paired)
      }
      const caller = authed(req, url)
      if (!caller) return json({ error: "unauthorized" }, 401)
      // the person on the other end, as they introduced themselves (shared runs)
      // URL-encoded by the page (headers can't carry most scripts); older pages send it plain
      const raw = req.headers.get("x-baton-user") ?? ""
      let name = raw
      try {
        name = decodeURIComponent(raw)
      } catch {}
      const who = name.trim().slice(0, 40) || undefined
      try {
        if (req.method === "GET" && path === "/api/view") return json(remoteView(rt))
        if (req.method === "GET" && path === "/api/stream") return stream(rt, req.signal, who, callerId(caller))
        if (req.method === "GET" && path === "/api/devices") return json({ ...remoteDevices(rt.projectRoot), current: callerId(caller) })
        // names of the project's files for @path completion: read-only, git ls-files only
        // the whole text of a result / message the bus clipped ("Open full result")
        if (req.method === "GET" && path === "/api/full") {
          const r = rt.fullText({ messageId: url.searchParams.get("msg") ?? undefined, resultId: url.searchParams.get("result") ?? undefined })
          return r ? json(r) : json({ error: "no stored text for that message" }, 404)
        }
        if (req.method === "GET" && path === "/api/files") return json(await projectFiles(rt.projectRoot, url.searchParams.get("q") ?? ""))
        // "while you were away": what happened since a moment (ms epoch), secrets redacted like notifications
        if (req.method === "GET" && path === "/api/digest") {
          const since = Number(url.searchParams.get("since"))
          if (!Number.isFinite(since) || since <= 0) return json({ error: "since (ms) required" }, 400)
          return json(remoteDigest(rt, since))
        }
        // memory per agent (the page asks every 10 s while its Memory panel shows; that keeps sampling on)
        if (req.method === "GET" && path === "/api/memory") return json(memoryPanel(await rt.resources.snapshot(true), rt.orchestrator()?.info.agentId))
        // one worker's unmerged diff, for commenting on its lines (read-only; capped for phones)
        if (req.method === "GET" && path === "/api/diff") {
          // like /diff: off when "diff" is taken out of [remote] commands
          if (!rt.config.remote.commands.includes("diff")) return json({ error: 'showing diffs here is off ("diff" in [remote] commands)', refused: true }, 403)
          const agentId = url.searchParams.get("agentId") ?? ""
          if (!rt.agents.has(agentId) && !rt.state.workspaces.has(agentId)) return json({ error: "no such agent" }, 404)
          const patch = await rt.collab.diff(agentId, [])
          const MAX = 512 * 1024
          if (patch.length <= MAX) return json({ patch })
          const cut = patch.lastIndexOf("\ndiff --git ", MAX)
          return json({ patch: patch.slice(0, cut > 0 ? cut + 1 : MAX), truncated: true })
        }
        if (req.method !== "POST") return json({ error: "method not allowed" }, 405)
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
        switch (path) {
          case "/api/submit": {
            const text = String(body.text ?? "").trim()
            if (!text) return json({ error: "empty" }, 400)
            const refused = remoteInputRefusal(rt, text)
            if (refused) return json({ error: refused, refused: true }, 403)
            const delivery = body.delivery === "steer" || body.delivery === "queue" ? body.delivery : undefined
            return json(await handleInput(rt, text, { who, delivery, origin: "remote" }))
          }
          case "/api/cancel":
            rt.cancelInput(String(body.inputId))
            return json({ ok: true })
          case "/api/edit":
            rt.editInput(String(body.inputId), String(body.text ?? ""))
            return json({ ok: true })
          case "/api/respond":
            return json({ ok: await respond(String(body.agentId), String(body.requestId), String(body.decision ?? body.optionId), who) })
          case "/api/answer": {
            // answers: { [question]: "label" | "a, b" | own text }; null / decline: true declines it
            const a = body.answers
            const answers =
              body.decline === true || a === null
                ? null
                : a && typeof a === "object" && !Array.isArray(a)
                  ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, String(v)]))
                  : undefined
            if (answers === undefined) return json({ error: "answers required" }, 400)
            await rt.answerQuestion(String(body.agentId), String(body.requestId), answers, who)
            return json({ ok: true })
          }
          case "/api/autonomy": {
            const mode = String(body.mode)
            if (!["normal", "ask", "auto", "yolo"].includes(mode)) return json({ error: "bad mode" }, 400)
            const refused = remoteAutonomyRefusal(rt, mode)
            if (refused) return json({ error: refused, refused: true }, 403)
            return json(await rt.setAutonomy(mode as "normal"))
          }
          case "/api/merge":
            // landing work in the project is never a stray tap: the page asks first and says so
            if (body.confirm !== true) return json({ error: "confirm the merge (send confirm: true)" }, 400)
            return json(await rt.collab.merge(String(body.agentId)))
          case "/api/devices/rename":
            return json(renameDevice(rt.projectRoot, String(body.deviceId), String(body.name ?? "")))
          case "/api/devices/revoke":
            return json(
              revokeRemote(rt.projectRoot, {
                deviceId: typeof body.deviceId === "string" ? body.deviceId : undefined,
                all: body.all === true,
                legacy: body.legacy === true,
              }),
            )
          case "/api/sleep":
            return json(await sleepNow(rt, String(body.agentId)))
          case "/api/interrupt":
            await rt.interrupt(String(body.agentId))
            return json({ ok: true })
          case "/api/plan":
            return json({ ok: rt.collab.decidePlan(body.approve === true, typeof body.notes === "string" ? body.notes : undefined) })
          case "/api/project/ignore":
            ignoreProjectWarning(rt)
            return json({ ok: true })
          case "/api/project/move": {
            // the wrong-project banner's Move: only to the folder Baton suggested, never a path from the phone
            // (typing /move <folder> there needs "move" in [remote] commands)
            if (body.confirm !== true) return json({ error: "confirm the move (send confirm: true)" }, 400)
            const guess = projectWarning(rt)?.guess
            if (!guess) return json({ error: "Baton has no folder to suggest here — use /move <folder> in the terminal" }, 400)
            const workers = body.workers === "merge" || body.workers === "stop" ? body.workers : undefined
            return json(await moveSession(rt, { to: guess, ...(workers ? { workers } : {}) }))
          }
        }
        return json({ error: "not found" }, 404)
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 400)
      }
    },
  })
  const port = server.port as number
  const scheme = certificate ? "https" : "http"
  const local = `${scheme}://127.0.0.1:${port}`
  const { token, legacyRevoked } = remoteSecrets(rt.projectRoot)
  const key = legacyRevoked ? "" : `#t=${token}`
  const lanUrls = opts.lan ? lanAddresses().map((a) => `${scheme}://${a}:${port}/${key}`) : []
  return {
    url: opts.lan && lanAddresses()[0] ? `${scheme}://${lanAddresses()[0]}:${port}` : local,
    openUrl: lanUrls[0] ?? `${local}/${key}`,
    lanUrls,
    port,
    lan: !!opts.lan,
    tls: !!certificate,
    fingerprint: certificate?.fingerprint,
    stop: () => server.stop(true),
  }
}

/** Newline-delimited JSON views, pushed when the run changes (at most ~4 per second). */
function stream(rt: Runtime, signal: AbortSignal, who: string | undefined, caller: string): Response {
  const viewerId = `web_${Math.random().toString(36).slice(2)}`
  if (who) rt.joinViewer(viewerId, who, "web")
  signal.addEventListener("abort", () => rt.leaveViewer(viewerId), { once: true })
  const enc = new TextEncoder()
  // feeds this connection already has, by version: each push carries only the ones that changed
  const sent = new Map<string, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let off: (() => void) | undefined
  let ping: ReturnType<typeof setInterval> | undefined
  const liveKey = `${rt.projectRoot}|${caller}`
  let cut: (() => void) | undefined
  const forget = () => {
    if (cut) streams.get(liveKey)?.delete(cut)
  }
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      const send = () => {
        timer = undefined
        try {
          const versions = new Map<string, number>()
          ctrl.enqueue(enc.encode(`${JSON.stringify(remoteView(rt, { sent, versions }))}\n`))
          // only what went out counts as sent: a view that failed to build goes out in full next time
          for (const [id, v] of versions) sent.set(id, v)
        } catch {}
      }
      send()
      off = rt.store.subscribe(() => {
        if (!timer) timer = setTimeout(send, 250)
      })
      // keep proxies / phones from closing an idle connection
      ping = setInterval(() => {
        try {
          ctrl.enqueue(enc.encode("\n"))
        } catch {}
      }, 15_000)
      const end = () => {
        forget()
        off?.()
        if (timer) clearTimeout(timer)
        clearInterval(ping)
        try {
          ctrl.close()
        } catch {}
      }
      signal.addEventListener("abort", end)
      // revoked: end the stream now; the page's reconnect then gets a 401
      cut = () => {
        rt.leaveViewer(viewerId)
        end()
      }
      if (!streams.has(liveKey)) streams.set(liveKey, new Set())
      streams.get(liveKey)?.add(cut)
    },
    cancel() {
      forget()
      rt.leaveViewer(viewerId)
      off?.()
      if (timer) clearTimeout(timer)
      clearInterval(ping)
    },
  })
  return new Response(body, { headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } })
}

// ───────────────────────────── lifecycle ─────────────────────────────

const running = new WeakMap<Runtime, RemoteServer>()

export function remoteServer(rt: Runtime): RemoteServer | undefined {
  return running.get(rt)
}

/** Start the web view (or return the running one; a different `lan` setting restarts it). */
export function ensureRemote(rt: Runtime, opts: { lan?: boolean; port?: number; rotate?: boolean; tls?: boolean; tailscale?: boolean } = {}): RemoteServer {
  const cur = running.get(rt)
  // anything not asked for keeps what is running (reopening /web after pressing l stays on the
  // network instead of restarting), else the config
  const lan = opts.lan ?? cur?.lan ?? rt.config.remote.lan
  const port = opts.port ?? rt.config.remote.port
  const tls = opts.tls ?? cur?.tls ?? rt.config.remote.tls === "self-signed"
  const tailscale = opts.tailscale ?? (cur ? !!cur.publicUrl : rt.config.remote.tailscale)
  if (cur && !opts.rotate && cur.lan === lan && cur.tls === tls && !!cur.publicUrl === tailscale && (!port || cur.port === port)) return cur
  cur?.stop()
  running.delete(rt)
  if (cur?.publicUrl) tailscaleUnserve()
  if (opts.rotate) remoteSecrets(rt.projectRoot, true)
  // tailscale terminates TLS itself and proxies to the local (plain) server
  const s = listenWithRetry(rt, { lan, tls: tls && !tailscale }, port, cur?.port)
  if (tailscale) {
    try {
      s.publicUrl = tailscaleServe(s.port)
      const sec = remoteSecrets(rt.projectRoot)
      s.openUrl = `${s.publicUrl}/${sec.legacyRevoked ? "" : `#t=${sec.token}`}`
      s.url = s.publicUrl
    } catch (e) {
      s.stop()
      throw e
    }
  }
  running.set(rt, s)
  rt.emit({ type: "log", data: { level: "info", message: `web view at ${s.url}${lan ? " (reachable on your network)" : ""}` } })
  return s
}

const inUse = (e: unknown) => /EADDRINUSE|address already in use|port \d+ in use|Failed to start server/i.test(String((e as { code?: string })?.code ?? e))

/**
 * Bind the web view. A restart reuses the previous port so the phone's link keeps working; the old
 * socket can take a moment to let go (Windows especially), so wait a little, then fall back to a
 * free port. A port you configured yourself is never swapped: that is a clear error instead.
 */
function listenWithRetry(rt: Runtime, o: { lan: boolean; tls: boolean }, configured: number, previous?: number): RemoteServer {
  const want = configured || previous || 0
  for (let attempt = 0; ; attempt++) {
    try {
      return startRemoteServer(rt, { ...o, port: want })
    } catch (e) {
      if (!want || !inUse(e)) throw e
      if (attempt < 10) {
        Bun.sleepSync(100)
        continue
      }
      if (configured) throw new Error(`port ${configured} is in use by another program: free it, or set remote.port = 0 to let Baton pick one`)
      return startRemoteServer(rt, { ...o, port: 0 })
    }
  }
}

/** A fresh one-time pairing link (10 minutes) for the running web view: what the QR code shows. */
export function remotePairing(rt: Runtime): Pairing {
  const s = running.get(rt)
  if (!s) throw new Error("the web view isn't running")
  const { code, expiresAt } = deviceStore(rt.projectRoot).newCode()
  return { pairUrl: `${s.url.replace(/\/$/, "")}/#p=${code}`, pairCode: code, pairExpiresAt: expiresAt }
}

export function stopRemote(rt: Runtime): void {
  if (running.get(rt)?.publicUrl) tailscaleUnserve()
  running.get(rt)?.stop()
  running.delete(rt)
}

/** Signed one-tap approve / deny links for a pending request, if phones can reach the web view. */
export function approvalLinks(rt: Runtime, agentId: string, requestId: string): { allow: string; deny: string } | undefined {
  const s = running.get(rt)
  const base = rt.config.remote.public_url?.replace(/\/$/, "") ?? s?.publicUrl ?? (s?.lan ? s.url : undefined)
  if (!base) return undefined
  const { secret } = remoteSecrets(rt.projectRoot)
  const link = (d: "allow" | "deny") => `${base}/act/${agentId}/${requestId}/${d}?sig=${signAction(secret, agentId, requestId, d)}`
  return { allow: link("allow"), deny: link("deny") }
}
