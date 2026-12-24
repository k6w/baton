/**
 * Remote access: a small web app served by the daemon so you can follow a run and answer it from
 * a phone or another machine — the inbox (approve / deny), the lead's thread, every agent's
 * activity, a task input, the autonomy dial, merge and interrupt.
 *
 * Off until started (`baton web`, `/web`). Bound to 127.0.0.1 unless `lan` is asked for. A phone pairs
 * by scanning a QR code with a one-time code (in the URL fragment, which browsers never send to servers)
 * and gets its own token (`Authorization: Bearer …`), revocable on its own; the older shared link token
 * still works until revoked ("legacy link"). The API is a fixed allowlist. A device paired from a browser
 * on this machine has full control (every command; `[remote] full_control`); every other one is held to
 * `[remote] commands` (remote-allow.ts). Shell commands stay in the terminal. One-tap approve/deny links in
 * notifications use per-request HMAC signatures instead, so no token leaves the machine.
 *
 * Read-only share links (`baton web --share`, `/share`; remote-shares.ts) carry their own `v_` token: such a
 * viewer may only use the routes marked `viewer` below (reading the run), gets everything with secrets
 * redacted, and shows up in presence as read-only. Every other route — and any route added later
 * without the mark — refuses it with 403.
 *
 * A paired device keeps working across daemon restarts: the port is remembered per project (the page's key is
 * stored per address), and a web view that was on when the daemon updated or crashed is started again.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { hostname, networkInterfaces, userInfo } from "node:os"
import { join } from "node:path"
import { digest, digestText, MASK, projectName, redactDeep, redactSecrets, stateDir } from "@batonsh/kernel"
import type { PendingQuestion, WrongProjectView } from "@batonsh/protocol"
import qrcode from "qrcode-generator"
import { dictationOf } from "./dictation/service.ts"
import { type Reply, webLive, webSetup, webStatus, webTranscribe } from "./dictation/web.ts"
import { hostAllowed, hostOf, misdirected } from "./host-guard.ts"
import { ignoreProjectWarning, moveSession, projectWarning } from "./move.ts"
import { pickOption } from "./policy.ts"
import { openProject, projectList } from "./projects.ts"
import { handleLink, mintLink } from "./remote-act.ts"
import { remoteAutonomyRefusal, remoteInputRefusal } from "./remote-allow.ts"
import { type Caller, type DeviceInfo, deviceName, deviceStore } from "./remote-devices.ts"
import { projectFiles } from "./remote-files.ts"
import { REMOTE_PAGE } from "./remote-page.ts"
import { formatSpan, parseDuration, SHARE_DEFAULT_TTL_MS, type ShareInfo, shareStore } from "./remote-shares.ts"
import { sleepNow } from "./resources.ts"
import type { Runtime } from "./runtime.ts"
import { maskShown, streamerMode } from "./streamer.ts"
import { catalog, newFromWeb, pinRun, renameRun, resumeFromWeb, spawnFromWeb, spawnRefusal, spawnRequest, webRuns } from "./web-api.ts"
import { serveAsset, serveManifest } from "./web-assets.ts"
import { commandCatalog, isWebCommand, Refused, runWebCommand, type WebDeps } from "./web-commands.ts"
import { pendingText, redeliver, submitFromWeb, webDelivery } from "./web-delivery.ts"
import { searchChats, webUsage } from "./web-insight.ts"
import { isWebSession, markWebSession, pageLeaves, pageOpened } from "./web-session.ts"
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
  /** The same link by 127.0.0.1: opened on this machine, the browser gets full control. */
  localPairUrl: string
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
const projectKey = (projectRoot: string) => createHash("sha1").update(projectRoot).digest("hex").slice(0, 16)
const secretsFile = (projectRoot: string) => join(remoteDir(), `${projectKey(projectRoot)}.json`)

/** How the web view last ran here: a new daemon listens on the same port, and restores it when it was cut off. */
interface ServerState {
  port: number
  lan: boolean
  tls: boolean
  tailscale: boolean
  /** Still on: cleared by `baton web --stop` and by stopping Baton, kept through an update or a crash. */
  on: boolean
  /** Its pages hold the session (web-session.ts): so they do after an update. */
  session?: boolean
}

const stateFile = (projectRoot: string) => join(remoteDir(), `${projectKey(projectRoot)}.server.json`)

function readServerState(projectRoot: string): ServerState | undefined {
  try {
    const s = JSON.parse(readFileSync(stateFile(projectRoot), "utf8")) as ServerState
    return Number.isInteger(s.port) && s.port > 0 && s.port < 65536 ? s : undefined
  } catch {
    return undefined
  }
}

function writeServerState(projectRoot: string, s: ServerState): void {
  try {
    mkdirSync(remoteDir(), { recursive: true, mode: 0o700 })
    writeFileSync(stateFile(projectRoot), JSON.stringify(s), { mode: 0o600 })
  } catch {}
}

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
  /** Read-only share links that still work, with how many browsers watch through each now. */
  shares: (ShareInfo & { watching: number })[]
}

export function remoteDevices(projectRoot: string): DeviceList {
  return {
    devices: deviceStore(projectRoot).list(),
    legacy: !remoteSecrets(projectRoot).legacyRevoked,
    shares: shareStore(projectRoot)
      .list()
      .map((s) => ({ ...s, watching: streams.get(`${projectRoot}|${s.id}`)?.size ?? 0 })),
  }
}

/** Sign a device out (`legacy`: the shared link; `shareId`: one share link; `all`: every device, share link and the shared link). */
export function revokeRemote(
  projectRoot: string,
  what: { deviceId?: string; shareId?: string; all?: boolean; legacy?: boolean },
): { ok: boolean; revoked: number } {
  const store = deviceStore(projectRoot)
  const shares = shareStore(projectRoot)
  let revoked = 0
  if (what.all) {
    for (const d of store.list()) closeStreams(projectRoot, d.id)
    revoked += store.revokeAll()
    for (const s of shares.list()) closeStreams(projectRoot, s.id)
    revoked += shares.revokeAll()
  } else {
    if (what.deviceId && store.revoke(what.deviceId)) {
      closeStreams(projectRoot, what.deviceId)
      revoked++
    }
    // a share id given as a device id (the lists show both) still works
    const sid = what.shareId ?? what.deviceId
    if (sid && shares.revoke(sid)) {
      closeStreams(projectRoot, sid)
      revoked++
    }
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
/** The stream each open page (x-baton-client) holds. */
const tabs = new Map<string, () => void>()
function closeStreams(projectRoot: string, caller: string): void {
  for (const close of [...(streams.get(`${projectRoot}|${caller}`) ?? [])]) close()
}
const callerId = (c: Caller) => (c.kind === "device" ? c.device.id : c.kind === "viewer" ? c.share.id : "legacy")

function same(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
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

/** What a share-link viewer is told about its access (the page's "watching (read-only)" badge). */
export interface ViewAccess {
  readOnly: true
  name: string
  sharedBy: string
  expiresAt: number
}

/**
 * The view as `caller` gets it: a read-only viewer's copy says so (`access`) and has every string
 * redacted — feeds, diffs, tool output, names — since it may be on someone else's screen.
 */
export function viewFor(rt: Runtime, caller: Caller, opts: { sent?: Map<string, number>; versions?: Map<string, number> } = {}) {
  const v = shown(rt, remoteView(rt, opts))
  if (caller.kind !== "viewer") return v
  const access: ViewAccess = { readOnly: true, name: caller.share.name, sharedBy: caller.share.sharedBy, expiresAt: caller.share.expiresAt }
  // a viewer can't act: the project-move banner (it offers a Move button) is not theirs to see
  const { wrongProject: _, ...rest } = v
  return { ...redactDeep(rest), access }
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

/** Streamer mode on (the app's toggle, saved in ui.json; config's ui.streamer by default)? */
export const streamerOn = (rt: Runtime): boolean => streamerMode(rt.projectRoot, rt.config.ui?.streamer)

/** What the page shows: with streamer mode on, emails, keys, IPs, your home path, … masked (ids stay). */
const shown = <T>(rt: Runtime, v: T): T => (streamerOn(rt) ? maskShown(v) : v)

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

// ───────────────────────────── routes ─────────────────────────────

interface RouteCtx {
  rt: Runtime
  req: Request
  url: URL
  body: Record<string, unknown>
  /** The person on the other end, as they introduced themselves. */
  who?: string
  caller: Caller
  /** The owner's browser: every command (`[remote] full_control`). */
  full: boolean
  deps: WebDeps
  respond: (agentId: string, requestId: string, decision: string, who?: string, reason?: string) => Promise<boolean>
}

interface Route {
  /** It reads the request body itself (not JSON). */
  raw?: true
  /** A read-only share-link viewer may use it. Only reading routes are marked; anything unmarked refuses viewers. */
  viewer?: true
  run(c: RouteCtx): Response | Promise<Response>
}

async function reply(r: Reply | Promise<Reply>): Promise<Response> {
  const { status, body } = await r
  const res = json(body, status)
  // answered before the upload was read: what is still coming must not be taken for the next request
  if (status === 413) res.headers.set("connection", "close")
  return res
}

/** An action that, without full control, needs `name` in `[remote] commands`. */
async function act({ rt, full }: RouteCtx, name: string, run: () => unknown): Promise<Response> {
  const refused = full ? undefined : remoteInputRefusal(rt, `/${name}`)
  if (refused) return json({ ok: false, error: refused, refused: true }, 403)
  return json(await run())
}

const OWNER_ONLY = "Only a browser with full control can switch projects."

/** GET routes: reading the run. */
const GET_ROUTES: Record<string, Route> = {
  "/api/view": { viewer: true, run: ({ rt, caller }) => json(viewFor(rt, caller)) },
  "/api/stream": { viewer: true, run: ({ rt, req, who, caller }) => stream(rt, req, who, caller) },
  // every slash command, and which this device may run
  "/api/commands": { run: ({ rt, full }) => json({ full, commands: commandCatalog(rt, full) }) },
  // agents, models and roles for the spawn dialog
  "/api/catalog": { run: async ({ rt }) => json(shown(rt, await catalog(rt))) },
  "/api/runs": { run: ({ rt, url }) => json(shown(rt, webRuns(rt, Number(url.searchParams.get("limit") ?? 30), url.searchParams.get("q") ?? ""))) },
  // words in what was said in this project's chats (secrets masked before anything is matched)
  "/api/search": { run: async ({ rt, url }) => json(shown(rt, await searchChats(rt, url.searchParams.get("q") ?? "", streamerOn(rt)))) },
  // cost, tokens and time: this chat by agent and model, every chat by day
  "/api/usage": { run: async ({ rt, url }) => json(shown(rt, await webUsage(rt, Number(url.searchParams.get("days") ?? 30)))) },
  // the recent projects, to switch to (their paths are the owner's business only)
  "/api/projects": {
    run: ({ rt, full }) => (full ? json(shown(rt, { projects: projectList(rt) })) : json({ error: OWNER_ONLY, refused: true }, 403)),
  },
  // what Baton learned from your corrections (the inbox lists it; undo is a POST)
  "/api/learned": { run: ({ rt }) => json(shown(rt, rt.learning.list())) },
  "/api/devices": { run: ({ rt, caller }) => json(shown(rt, { ...remoteDevices(rt.projectRoot), current: callerId(caller) })) },
  // speech to text for the message box: is it set up, what would setup download
  "/api/dictate": { run: ({ rt, full }) => json(shown(rt, webStatus(dictationOf(rt), full))) },
  // names of the project's files for @path completion: read-only, git ls-files only (viewers have no composer)
  "/api/files": { run: async ({ rt, url }) => json(await projectFiles(rt.projectRoot, url.searchParams.get("q") ?? "")) },
  // the whole text of a message that is still waiting (the view cuts long ones), to change it in the message box
  "/api/pending": { run: ({ rt, url }) => json({ text: pendingText(rt, url.searchParams.get("id") ?? "", streamerOn(rt)) }) },
  // the whole text of a result / message the bus clipped ("Open full result"); not for read-only viewers
  "/api/full": {
    run: ({ rt, url }) => {
      const r = rt.fullText({ messageId: url.searchParams.get("msg") ?? undefined, resultId: url.searchParams.get("result") ?? undefined })
      return r ? json(shown(rt, r)) : json({ error: "no stored text for that message" }, 404)
    },
  },
  // a worker's diff for the review screen; like /diff: off when "diff" is taken out of [remote] commands
  "/api/diff": {
    run: async ({ rt, url, full }) => {
      if (!full && !rt.config.remote.commands.includes("diff"))
        return json({ error: 'showing diffs here is off ("diff" in [remote] commands)', refused: true }, 403)
      const agentId = url.searchParams.get("agentId") ?? ""
      if (!rt.agents.has(agentId) && !rt.state.workspaces.has(agentId)) return json({ error: "no such agent" }, 404)
      const patch = await rt.collab.diff(agentId, [])
      const MAX = 512 * 1024
      if (patch.length <= MAX) return json(shown(rt, { patch }))
      const cut = patch.lastIndexOf("\ndiff --git ", MAX)
      return json(shown(rt, { patch: patch.slice(0, cut > 0 ? cut + 1 : MAX), truncated: true }))
    },
  },
  // "while you were away": what happened since a moment (ms epoch), secrets redacted like notifications
  "/api/digest": {
    viewer: true,
    run: ({ rt, url }) => {
      const since = Number(url.searchParams.get("since"))
      if (!Number.isFinite(since) || since <= 0) return json({ error: "since (ms) required" }, 400)
      return json(shown(rt, remoteDigest(rt, since)))
    },
  },
  // the team's PLAN doc (the Plan tab): viewers may read it (secrets redacted), not edit it
  "/api/plan-doc": {
    viewer: true,
    run: ({ rt, caller }) => {
      const doc = rt.planDoc.read()
      return json(shown(rt, caller.kind === "viewer" ? redactDeep(doc) : doc))
    },
  },
  // memory per agent (the page asks every 10 s while its Memory panel shows; that keeps sampling on)
  "/api/memory": {
    viewer: true,
    run: async ({ rt, caller }) => {
      const m = memoryPanel(await rt.resources.snapshot(true), rt.orchestrator()?.info.agentId)
      return json(shown(rt, caller.kind === "viewer" ? redactDeep(m) : m))
    },
  },
}

/** POST routes: everything that acts on the run. None is open to viewers. */
const POST_ROUTES: Record<string, Route> = {
  "/api/submit": {
    run: async ({ rt, body, who, full, deps }) => {
      const text = String(body.text ?? "").trim()
      if (!text) return json({ error: "empty" }, 400)
      const refused = full ? undefined : remoteInputRefusal(rt, text)
      if (refused) return json({ error: refused, refused: true }, 403)
      // the terminal's panels (/costs, /history, …) typed in the message box
      if (text.startsWith("/") && isWebCommand(text)) {
        const r = await runWebCommand(rt, text, { full, who, deps })
        return json(shown(rt, { routedTo: [], command: r.title.slice(1), output: r.output }))
      }
      return json(await submitFromWeb(rt, text, webDelivery(body.delivery), { who, origin: "remote", owner: full }))
    },
  },
  // a recording (WAV) to text; the text goes back to this browser only
  "/api/dictate": { raw: true, run: ({ rt, req }) => reply(webTranscribe(dictationOf(rt), req)) },
  // a recording that goes on: its latest seconds in, the text so far back
  "/api/dictate/live": { raw: true, run: ({ rt, req, url }) => reply(webLive(dictationOf(rt), req, url.searchParams)) },
  // recording began: load the model meanwhile
  "/api/dictate/warm": {
    run: ({ rt }) => {
      dictationOf(rt).warm()
      return json({ ok: true })
    },
  },
  "/api/dictate/setup": { run: ({ rt, body, full }) => reply(webSetup(dictationOf(rt), body, full)) },
  // any slash command, answering with what it printed
  "/api/command": {
    run: async ({ rt, body, who, full, deps }) => {
      const text = String(body.text ?? "").trim()
      if (!text.startsWith("/")) return json({ ok: false, error: "send a /command" }, 400)
      try {
        const r = await runWebCommand(rt, text, { full, who, deps })
        return json({ ok: true, ...shown(rt, r) })
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e)
        return e instanceof Refused ? json({ ok: false, error, refused: true }, 403) : json({ ok: false, error })
      }
    },
  },
  "/api/spawn": {
    run: async ({ rt, body, who, full }) => {
      const s = spawnRequest(body)
      const refused = full ? undefined : spawnRefusal(rt, s)
      if (refused) return json({ ok: false, error: refused, refused: true }, 403)
      return json(await spawnFromWeb(rt, s, who))
    },
  },
  "/api/runs/resume": { run: (c) => act(c, "resume", () => resumeFromWeb(c.rt, String(c.body.runId), c.body.force === true)) },
  "/api/runs/new": { run: (c) => act(c, "new", () => newFromWeb(c.rt, c.body.force === true)) },
  "/api/runs/rename": { run: (c) => act(c, "history", () => renameRun(c.rt, String(c.body.runId), String(c.body.name ?? ""))) },
  "/api/runs/pin": { run: (c) => act(c, "history", () => pinRun(c.rt, String(c.body.runId), c.body.pinned === true)) },
  // start (or find) another recent project's Baton: answers with a one-time link that pairs this browser there
  "/api/projects/open": {
    run: async ({ rt, body, full }) => (full ? json(await openProject(rt, String(body.id ?? ""))) : json({ ok: false, error: OWNER_ONLY, refused: true }, 403)),
  },
  // the page is being closed (pagehide)
  "/api/leave": {
    run: ({ rt, req }) => {
      pageLeaves(rt, tabOf(req) ?? "")
      return json({ ok: true })
    },
  },
  "/api/cancel": {
    run: ({ rt, body }) => {
      rt.cancelInput(String(body.inputId))
      return json({ ok: true })
    },
  },
  // a message that is still waiting: into the running turn after all, or stop the turn for it
  "/api/deliver": {
    run: async ({ rt, body }) => {
      const delivery = webDelivery(body.delivery)
      if (!delivery) return json({ error: "delivery: steer, queue or interrupt" }, 400)
      await redeliver(rt, String(body.inputId), delivery)
      return json({ ok: true })
    },
  },
  "/api/edit": {
    run: ({ rt, body }) => {
      rt.editInput(String(body.inputId), String(body.text ?? ""))
      return json({ ok: true })
    },
  },
  "/api/learn/apply": {
    run: ({ rt, body }) => {
      const target = body.target === "note" || body.target === "skill" || body.target === "rule" ? body.target : undefined
      let text = typeof body.text === "string" && body.text.trim() ? body.text : undefined
      // streamer mode: the page was sent the offer masked, so its edit box starts out masked
      const original = rt.state.learnOffers.get(String(body.offerId))?.text
      if (text && original !== undefined && text.includes(MASK) && !original.includes(MASK)) {
        if (text.trim() === maskShown(original).trim())
          text = undefined // not edited: keep the real text
        else return json({ error: "This text still has masked (•••) parts. Turn streamer mode off to edit it, or accept it unedited." }, 400)
      }
      return json({
        ok: true,
        ...rt.learning.apply(String(body.offerId), {
          ...(target ? { target } : {}),
          ...(text ? { text } : {}),
          ...(typeof body.skill === "string" && body.skill ? { skill: body.skill } : {}),
        }),
      })
    },
  },
  "/api/learn/dismiss": {
    run: ({ rt, body }) => {
      rt.learning.dismiss(String(body.offerId))
      return json({ ok: true })
    },
  },
  // the user adds a line to the PLAN's Log from the web view
  "/api/plan-doc/note": {
    run: ({ rt, body, who }) => {
      const text = String(body.text ?? "").trim()
      if (!text) return json({ error: "empty" }, 400)
      return json({ ok: true, doc: rt.planDoc.note(text, who ? `${who} (user)` : "user", true) })
    },
  },
  "/api/learn/undo": { run: ({ rt, body }) => json({ ok: true, learned: rt.learning.undo(String(body.id)) }) },
  "/api/respond": {
    run: async ({ body, who, respond }) =>
      json({
        ok: await respond(
          String(body.agentId),
          String(body.requestId),
          String(body.decision ?? body.optionId),
          who,
          typeof body.reason === "string" ? body.reason : undefined,
        ),
      }),
  },
  "/api/answer": {
    run: async ({ rt, body, who }) => {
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
    },
  },
  "/api/autonomy": {
    run: async ({ rt, body, full }) => {
      const mode = String(body.mode)
      if (!["normal", "ask", "auto", "yolo"].includes(mode)) return json({ error: "bad mode" }, 400)
      const refused = full ? undefined : remoteAutonomyRefusal(rt, mode)
      if (refused) return json({ error: refused, refused: true }, 403)
      return json(await rt.setAutonomy(mode as "normal"))
    },
  },
  "/api/merge": {
    run: async ({ rt, body }) => {
      // landing work in the project is never a stray tap: the page asks first and says so
      if (body.confirm !== true) return json({ error: "confirm the merge (send confirm: true)" }, 400)
      return json(await rt.collab.merge(String(body.agentId)))
    },
  },
  "/api/devices/rename": { run: ({ rt, body }) => json(renameDevice(rt.projectRoot, String(body.deviceId), String(body.name ?? ""))) },
  "/api/devices/revoke": {
    run: ({ rt, body }) =>
      json(
        revokeRemote(rt.projectRoot, {
          deviceId: typeof body.deviceId === "string" ? body.deviceId : undefined,
          shareId: typeof body.shareId === "string" ? body.shareId : undefined,
          all: body.all === true,
          legacy: body.legacy === true,
        }),
      ),
  },
  "/api/sleep": { run: async ({ rt, body }) => json(await sleepNow(rt, String(body.agentId))) },
  /** Programs an agent left running: end the listed pids, keep the rest; `remember` program names become rules. */
  "/api/leftovers": {
    run: async ({ rt, body }) => {
      const end = Array.isArray(body.end) ? body.end.map(Number).filter((n: number) => n > 0) : []
      const remember = Array.isArray(body.remember) ? body.remember.map(String) : []
      return json(await rt.leftovers.resolve(String(body.batchId), end, remember))
    },
  },
  "/api/leftovers/end": { run: async ({ rt, body }) => json(await rt.leftovers.endKept(Number(body.pid))) },
  "/api/interrupt": {
    run: async ({ rt, body }) => {
      await rt.interrupt(String(body.agentId))
      return json({ ok: true })
    },
  },
  // spec-first: approve the lead's spec + tests, or send notes back
  "/api/spec": { run: ({ rt, body }) => json({ ok: rt.spec.decide(body.approve === true, typeof body.notes === "string" ? body.notes : undefined) }) },
  "/api/plan": {
    run: ({ rt, body }) => json({ ok: rt.collab.decidePlan(body.approve === true, typeof body.notes === "string" ? body.notes : undefined) }),
  },
  "/api/project/ignore": {
    run: ({ rt }) => {
      ignoreProjectWarning(rt)
      return json({ ok: true })
    },
  },
  "/api/project/move": {
    run: async ({ rt, body }) => {
      // the wrong-project banner's Move: only to the folder Baton suggested, never a path from the phone
      // (typing /move <folder> there needs "move" in [remote] commands)
      if (body.confirm !== true) return json({ error: "confirm the move (send confirm: true)" }, 400)
      const guess = projectWarning(rt)?.guess
      if (!guess) return json({ error: "Baton has no folder to suggest here — use /move <folder> in the terminal" }, 400)
      const workers = body.workers === "merge" || body.workers === "stop" ? body.workers : undefined
      return json(await moveSession(rt, { to: guess, ...(workers ? { workers } : {}) }))
    },
  },
}

/**
 * Every token-authenticated API route and whether a read-only viewer may use it. Besides these the
 * server has /api/pair (no token: trades a pairing code) and /act/… (per-request HMAC signature).
 */
export function remoteRoutes(): { method: "GET" | "POST"; path: string; viewer: boolean }[] {
  return [
    ...Object.entries(GET_ROUTES).map(([path, r]) => ({ method: "GET" as const, path, viewer: !!r.viewer })),
    ...Object.entries(POST_ROUTES).map(([path, r]) => ({ method: "POST" as const, path, viewer: !!r.viewer })),
  ]
}

export const READ_ONLY_REFUSAL = "This is a read-only link: you can watch the run, not act on it."

/** Headers a proxy adds (tailscale serve, tunnels, reverse proxies): the request came from somewhere else. */
const FORWARDED = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip", "cf-connecting-ip", "tailscale-user-login"]

/**
 * Is this a browser on this machine talking to it directly? The socket address decides; the headers can only
 * say no (a proxy on this machine connects from loopback too, and names itself or the public host).
 */
export function fromThisMachine(req: Request, address: string): boolean {
  if (!/^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/.test(address)) return false
  if (!["localhost", "127.0.0.1", "::1"].includes(hostOf(req.headers.get("host")))) return false
  return !FORWARDED.some((h) => req.headers.has(h))
}

/**
 * From this machine, as far as Baton can tell. With `public_url` set a proxy fronts it, and one that adds no
 * forwarding header (nginx by default) is indistinguishable from the owner's browser: nobody counts as local.
 */
const isLocal = (rt: Runtime, req: Request, address: string) => !rt.config.remote.public_url && fromThisMachine(req, address)

/** Whether `caller`, asking from `local` or not, has full control (`[remote] full_control`). */
function hasFullControl(rt: Runtime, caller: Caller, local: boolean): boolean {
  const who = rt.config.remote.full_control
  if (caller.kind === "viewer" || who === "none") return false
  return who === "all" || (local && caller.kind === "device" && !!caller.device.local)
}

export function startRemoteServer(rt: Runtime, opts: { lan?: boolean; port?: number; tls?: boolean } = {}): RemoteServer {
  const certificate = opts.tls ? remoteCertificate(rt.projectRoot) : undefined
  const { secret } = remoteSecrets(rt.projectRoot)
  const devices = deviceStore(rt.projectRoot)
  const shares = shareStore(rt.projectRoot)
  const authed = (req: Request, url: URL, from: string): Caller | "blocked" | undefined => {
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]
    const t = bearer ?? url.searchParams.get("t") ?? ""
    if (!t) return undefined
    // share tokens: wrong ones count against the address, like pairing codes
    if (t.startsWith("v_")) {
      if (shares.blocked(from)) return "blocked"
      const share = shares.check(t, from)
      return share ? { kind: "viewer", share } : undefined
    }
    const device = devices.check(t)
    if (device) return { kind: "device", device }
    // read each time: revoking or rotating the link applies to a running server
    const s = remoteSecrets(rt.projectRoot)
    return !s.legacyRevoked && same(t, s.token) ? { kind: "legacy" } : undefined
  }
  const deps: WebDeps = {
    share: (name, expires) => remoteShare(rt, { name, expires }),
    devices: () => remoteDevices(rt.projectRoot),
  }
  const respond = async (agentId: string, requestId: string, decision: "allow" | "deny" | string, who?: string, reason?: string) => {
    const p = rt.state.approvals.get(requestId)
    if (!p || p.agentId !== agentId) return false
    const opt = decision === "allow" || decision === "deny" ? pickOption(p.options, decision) : p.options.find((o) => o.optionId === decision)
    await rt.resolvePermission(agentId, requestId, opt?.optionId ?? null, "user", who, reason)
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
      if (req.method === "GET" && path.startsWith("/assets/")) return serveAsset(path)
      if (req.method === "GET" && path === "/manifest.webmanifest") return serveManifest()
      // one-tap answers from a notification: signed per request, expiring, single use, no token needed
      const link = await handleLink(rt, req, url, secret, respond, rt.state.projectName || projectName(rt.projectRoot))
      if (link) return link
      if (!path.startsWith("/api/")) return new Response("not found", { status: 404 })
      // a scanned QR code: trade the one-time code for this device's own token
      if (path === "/api/pair") {
        if (req.method !== "POST") return json({ error: "method not allowed" }, 405)
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
        const name = typeof body.name === "string" && body.name.trim() ? body.name : deviceName(req.headers.get("user-agent"))
        const from = srv.requestIP(req)?.address ?? ""
        if (devices.pairBlocked(from)) return json({ error: "Too many wrong pairing codes from this device. Try again later." }, 429)
        const paired = devices.pair(String(body.code ?? ""), name, from, isLocal(rt, req, from), (id) => !!streams.get(`${rt.projectRoot}|${id}`)?.size)
        if (!paired) return json({ error: "This pairing code is wrong, used or expired. Show a new one with baton web (or /web)." }, 403)
        rt.emit({ type: "log", data: { level: "info", message: `web view: paired ${paired.device.name}` } })
        return json(paired)
      }
      const address = srv.requestIP(req)?.address ?? ""
      const caller = authed(req, url, address)
      if (caller === "blocked") return json({ error: "Too many wrong links from this device. Try again later." }, 429)
      if (!caller) return json({ error: "unauthorized" }, 401)
      // the person on the other end, as they introduced themselves (shared runs)
      // URL-encoded by the page (headers can't carry most scripts); older pages send it plain
      const raw = req.headers.get("x-baton-user") ?? ""
      let name = raw
      try {
        name = decodeURIComponent(raw)
      } catch {}
      const who = name.trim().slice(0, 40) || undefined
      const route = req.method === "GET" ? GET_ROUTES[path] : req.method === "POST" ? POST_ROUTES[path] : undefined
      // read-only links: only the routes marked for viewers, whatever the method or path
      if (caller.kind === "viewer" && !route?.viewer) return json({ error: READ_ONLY_REFUSAL, readOnly: true }, 403)
      if (!route) return json({ error: req.method === "POST" ? "not found" : "method not allowed" }, req.method === "POST" ? 404 : 405)
      try {
        const body = req.method === "POST" && !route.raw ? ((await req.json().catch(() => ({}))) as Record<string, unknown>) : {}
        const full = hasFullControl(rt, caller, isLocal(rt, req, address))
        return await route.run({ rt, req, url, body, who, caller, full, deps, respond })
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

/** Which open page a request comes from. */
const tabOf = (req: Request) => req.headers.get("x-baton-client")?.slice(0, 64) || undefined

/** Newline-delimited JSON views, pushed when the run changes (at most ~4 per second). */
function stream(rt: Runtime, req: Request, who: string | undefined, from: Caller): Response {
  const signal = req.signal
  const caller = callerId(from)
  const liveKey = `${rt.projectRoot}|${caller}`
  const share = from.kind === "viewer" ? from.share : undefined
  // the same page reconnecting (after sleep or a network change its old connection can linger): drop the old one
  const tab = tabOf(req)
  const tabKey = tab ? `${liveKey}|${tab}` : undefined
  if (tabKey) tabs.get(tabKey)?.()
  // a share link lets a few browsers watch at once, not everyone it gets forwarded to
  if (share && (streams.get(liveKey)?.size ?? 0) >= share.maxViewers)
    return json({ error: `This link is already open in ${share.maxViewers} browser${share.maxViewers === 1 ? "" : "s"}: ask for a new one.` }, 429)
  const viewerId = `web_${Math.random().toString(36).slice(2)}`
  // viewers show up under the name the link was made for (marked read-only), not one they pick
  if (share) rt.joinViewer(viewerId, share.name, "share", true)
  else if (who) rt.joinViewer(viewerId, who, "web")
  signal.addEventListener("abort", () => rt.leaveViewer(viewerId), { once: true })
  const enc = new TextEncoder()
  // feeds this connection already has, by version: each push carries only the ones that changed
  const sent = new Map<string, number>()
  let masked = streamerOn(rt)
  let timer: ReturnType<typeof setTimeout> | undefined
  let off: (() => void) | undefined
  let ping: ReturnType<typeof setInterval> | undefined
  let flip: ReturnType<typeof setInterval> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let cut: (() => void) | undefined
  // a read-only viewer doesn't keep your session up
  const closed = share ? undefined : pageOpened(rt, tab)
  const forget = () => {
    closed?.()
    if (cut) streams.get(liveKey)?.delete(cut)
    if (tabKey && tabs.get(tabKey) === cut) tabs.delete(tabKey)
  }
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      const send = () => {
        timer = undefined
        try {
          // streamer mode flipped: what the page has was sent the other way, so every feed goes again
          if (streamerOn(rt) !== masked) {
            masked = !masked
            sent.clear()
          }
          const versions = new Map<string, number>()
          ctrl.enqueue(enc.encode(`${JSON.stringify(viewFor(rt, from, { sent, versions }))}\n`))
          // only what went out counts as sent: a view that failed to build goes out in full next time
          for (const [id, v] of versions) sent.set(id, v)
        } catch {}
      }
      send()
      off = rt.store.subscribe(() => {
        if (!timer) timer = setTimeout(send, 250)
      })
      // keep proxies / phones from closing an idle connection, and let the page tell a dead one (30 s of silence)
      ping = setInterval(() => {
        try {
          ctrl.enqueue(enc.encode("\n"))
        } catch {}
      }, 10_000)
      // the toggle changes no event: look for it every 2 s (a stat of ui.json while nothing changed)
      flip = setInterval(() => {
        if (streamerOn(rt) !== masked && !timer) timer = setTimeout(send, 0)
      }, 2_000)
      const end = () => {
        forget()
        off?.()
        if (timer) clearTimeout(timer)
        if (expiry) clearTimeout(expiry)
        clearInterval(ping)
        clearInterval(flip)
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
      if (tabKey) tabs.set(tabKey, cut)
      // an expiring link ends on time, not on the viewer's next request
      if (share) expiry = setTimeout(() => cut?.(), Math.max(0, share.expiresAt - Date.now()))
    },
    cancel() {
      forget()
      rt.leaveViewer(viewerId)
      off?.()
      if (timer) clearTimeout(timer)
      if (expiry) clearTimeout(expiry)
      clearInterval(ping)
      clearInterval(flip)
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
export function ensureRemote(
  rt: Runtime,
  opts: { lan?: boolean; port?: number; rotate?: boolean; tls?: boolean; tailscale?: boolean; session?: boolean } = {},
): RemoteServer {
  if (opts.session) markWebSession(rt)
  const cur = running.get(rt)
  // anything not asked for keeps what is running (reopening /web after pressing l stays on the
  // network instead of restarting), else the config
  const lan = opts.lan ?? cur?.lan ?? rt.config.remote.lan
  const port = opts.port ?? rt.config.remote.port
  const before = readServerState(rt.projectRoot)
  const tls = opts.tls ?? cur?.tls ?? rt.config.remote.tls === "self-signed"
  const tailscale = opts.tailscale ?? (cur ? !!cur.publicUrl : rt.config.remote.tailscale)
  if (cur && !opts.rotate && cur.lan === lan && cur.tls === tls && !!cur.publicUrl === tailscale && (!port || cur.port === port)) {
    if (opts.session) writeServerState(rt.projectRoot, { port: cur.port, lan, tls, tailscale, on: true, session: true })
    return cur
  }
  cur?.stop()
  running.delete(rt)
  if (cur?.publicUrl) tailscaleUnserve()
  if (opts.rotate) remoteSecrets(rt.projectRoot, true)
  // tailscale terminates TLS itself and proxies to the local (plain) server
  // the port of last time, so paired devices find it again (their key is stored per address)
  const s = listenWithRetry(rt, { lan, tls: tls && !tailscale }, port, cur?.port ?? before?.port)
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
  writeServerState(rt.projectRoot, { port: s.port, lan, tls, tailscale, on: true, ...(isWebSession(rt) ? { session: true } : {}) })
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
export function remotePairing(rt: Runtime, opts: { launcher?: boolean } = {}): Pairing {
  const s = running.get(rt)
  if (!s) throw new Error("the web view isn't running")
  const { code, expiresAt } = deviceStore(rt.projectRoot).newCode(opts.launcher)
  const local = `${s.tls && !s.publicUrl ? "https" : "http"}://127.0.0.1:${s.port}`
  const pairUrl = `${s.url.replace(/\/$/, "")}/#p=${code}`
  // behind public_url no link gives full control, so there is no separate one to point at
  const localPairUrl = rt.config.remote.public_url ? pairUrl : `${local}/#p=${code}`
  return { pairUrl, localPairUrl, pairCode: code, pairExpiresAt: expiresAt }
}

/** `keep`: the daemon is being replaced (an update): the next one starts the web view again. */
export function stopRemote(rt: Runtime, opts: { keep?: boolean } = {}): void {
  if (running.get(rt)?.publicUrl) tailscaleUnserve()
  running.get(rt)?.stop()
  running.delete(rt)
  const state = opts.keep ? undefined : readServerState(rt.projectRoot)
  if (state?.on) writeServerState(rt.projectRoot, { ...state, on: false, session: false })
}

/** Start the web view again if the last daemon here was cut off with it on (an update, a crash, a reboot). */
export function restoreRemote(rt: Runtime, opts: { updated?: boolean } = {}): RemoteServer | undefined {
  const s = readServerState(rt.projectRoot)
  return s?.on ? ensureRemote(rt, { lan: s.lan, tls: s.tls, tailscale: s.tailscale, session: s.session && opts.updated }) : undefined
}

/**
 * The web view as a starting daemon should have it: as it was when the last one was cut off (that wins over the
 * config, so `baton web --lan` survives), else started when `autostart` says so. `updated`: `baton update` restarted
 * it, so the session goes on as it was; after a crash whoever starts the daemon decides what holds it.
 */
export function startRemoteOnBoot(rt: Runtime, opts: { updated?: boolean } = {}): void {
  if (!restoreRemote(rt, opts) && rt.config.remote.autostart) ensureRemote(rt)
}

/** Where a phone reaches the web view (for links in notifications), if it can. */
export function linkBase(rt: Runtime): string | undefined {
  const s = running.get(rt)
  return (rt.config.remote.public_url?.replace(/\/$/, "") ?? s?.publicUrl ?? (s?.lan ? s.url : undefined))?.replace(/\/$/, "")
}

/** Signed one-tap approve / deny links for a pending request (15 minutes, single use), if phones can reach the web view. */
export function approvalLinks(rt: Runtime, agentId: string, requestId: string, now = Date.now()): { allow: string; deny: string; open: string } | undefined {
  const base = linkBase(rt)
  if (!base) return undefined
  const { secret } = remoteSecrets(rt.projectRoot)
  const link = (d: "allow" | "deny") => mintLink(base, secret, "act", agentId, requestId, d, now)
  return { allow: link("allow"), deny: link("deny"), open: `${base}/#/inbox/${requestId}` }
}

/** One-tap answer links for a question's options (single question, single choice only) and an Open link for the rest. */
export function questionLinks(rt: Runtime, q: PendingQuestion, now = Date.now()): { options: { label: string; url: string }[]; open: string } | undefined {
  const base = linkBase(rt)
  if (!base) return undefined
  const { secret } = remoteSecrets(rt.projectRoot)
  const first = q.questions[0]
  const oneTap = q.questions.length === 1 && first && !first.multiSelect
  const options = oneTap ? first.options.map((o, i) => ({ label: o.label, url: mintLink(base, secret, "ans", q.agentId, q.requestId, String(i), now) })) : []
  return { options, open: `${base}/#/inbox/${q.requestId}` }
}

/** A read-only share link, as `remote.share` reports it. */
export interface ShareLink {
  /** Open it to watch: the share token is in the fragment (never sent to servers by browsers, never a device token). */
  url: string
  qr: string[]
  share: ShareInfo
  /** "2h", "45m": how long it works. */
  expiresIn: string
  /** Things to say loudly before handing the link out. */
  warnings: string[]
}

/** What to warn about when a share link is made on a server like `s`. */
export function shareWarnings(s: { lan: boolean; tls: boolean; publicUrl?: string }, publicUrl?: string): string[] {
  const out: string[] = []
  const reachable = s.lan || !!s.publicUrl || !!publicUrl
  if (!reachable)
    out.push("This link only works on this machine (127.0.0.1): nobody else can open it. Add --lan (same network), --tailscale, or set [remote] public_url.")
  if (s.lan && !s.tls && !s.publicUrl) out.push("Plain HTTP on your network: anyone on it can read the run as it streams. Add --https or use --tailscale.")
  if (reachable) out.push("Anyone with this link can watch the run until it expires or you revoke it. Secrets are redacted; code, plans and messages are not.")
  return out
}

const osUser = () => {
  try {
    return userInfo().username
  } catch {
    return ""
  }
}

/** Make a read-only share link (starting the web view if needed). `expires`: "2h", "30m", … (default `[remote] share_ttl`). */
export function remoteShare(
  rt: Runtime,
  opts: { name?: string; expires?: string; maxViewers?: number; sharedBy?: string; lan?: boolean; tls?: boolean; tailscale?: boolean } = {},
): ShareLink {
  const asked = opts.expires ? parseDuration(opts.expires) : undefined
  if (opts.expires && !asked) throw new Error(`"${opts.expires}" isn't a duration: use e.g. 2h, 30m or 1d`)
  const ttlMs = asked ?? parseDuration(rt.config.remote.share_ttl) ?? SHARE_DEFAULT_TTL_MS
  const s = ensureRemote(rt, { lan: opts.lan, tls: opts.tls, tailscale: opts.tailscale })
  const { token, share } = shareStore(rt.projectRoot).create({
    name: opts.name,
    sharedBy: opts.sharedBy || osUser(),
    ttlMs,
    maxViewers: opts.maxViewers ?? rt.config.remote.share_max_viewers,
  })
  const base = (s.publicUrl ?? rt.config.remote.public_url ?? s.url).replace(/\/$/, "")
  const url = `${base}/#v=${token}`
  rt.emit({ type: "log", data: { level: "info", message: `web view: read-only link for ${share.name} (${formatSpan(share.expiresAt - share.createdAt)})` } })
  return { url, qr: qrLines(url), share, expiresIn: formatSpan(share.expiresAt - Date.now()), warnings: shareWarnings(s, rt.config.remote.public_url) }
}
