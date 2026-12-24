/**
 * The web app's logos and fonts: a fixed list, served without a token and embedded in the compiled binary.
 * Requests are looked up in the map by exact path, so nothing else on disk can be reached.
 */
import amp from "../../../docs/assets/agents/amp.svg" with { type: "file" }
import claude from "../../../docs/assets/agents/claude-color.svg" with { type: "file" }
import cline from "../../../docs/assets/agents/cline.svg" with { type: "file" }
import cursor from "../../../docs/assets/agents/cursor.svg" with { type: "file" }
import gemini from "../../../docs/assets/agents/gemini-color.svg" with { type: "file" }
import copilot from "../../../docs/assets/agents/githubcopilot.svg" with { type: "file" }
import goose from "../../../docs/assets/agents/goose.svg" with { type: "file" }
import junie from "../../../docs/assets/agents/junie-color.svg" with { type: "file" }
import kimi from "../../../docs/assets/agents/kimi-color.svg" with { type: "file" }
import kiro from "../../../docs/assets/agents/kiro.svg" with { type: "file" }
import mistral from "../../../docs/assets/agents/mistral-color.svg" with { type: "file" }
import openai from "../../../docs/assets/agents/openai.svg" with { type: "file" }
import opencode from "../../../docs/assets/agents/opencode.svg" with { type: "file" }
import openhands from "../../../docs/assets/agents/openhands-color.svg" with { type: "file" }
import qwen from "../../../docs/assets/agents/qwen-color.svg" with { type: "file" }
import appleIcon from "../../../docs/assets/app/apple-touch-icon.png" with { type: "file" }
import icon192 from "../../../docs/assets/app/icon-192.png" with { type: "file" }
import icon512 from "../../../docs/assets/app/icon-512.png" with { type: "file" }
import iconMaskable from "../../../docs/assets/app/icon-maskable-512.png" with { type: "file" }
import mono from "../../../docs/assets/fonts/jetbrains-mono.woff2" with { type: "file" }
import monoSymbols from "../../../docs/assets/fonts/jetbrains-mono-symbols.woff2" with { type: "file" }
import plex from "../../../docs/assets/fonts/plex-sans.woff2" with { type: "file" }
import plexItalic from "../../../docs/assets/fonts/plex-sans-italic.woff2" with { type: "file" }

const LOGOS = {
  amp,
  "claude-color": claude,
  cline,
  cursor,
  "gemini-color": gemini,
  githubcopilot: copilot,
  goose,
  "junie-color": junie,
  "kimi-color": kimi,
  kiro,
  "mistral-color": mistral,
  openai,
  opencode,
  "openhands-color": openhands,
  "qwen-color": qwen,
}

const ADAPTER_LOGOS: Record<string, keyof typeof LOGOS> = {
  amp: "amp",
  claude: "claude-color",
  cline: "cline",
  cursor: "cursor",
  gemini: "gemini-color",
  copilot: "githubcopilot",
  goose: "goose",
  junie: "junie-color",
  kimi: "kimi-color",
  kiro: "kiro",
  "mistral-vibe": "mistral-color",
  codex: "openai",
  opencode: "opencode",
  openhands: "openhands-color",
  qwen: "qwen-color",
}

/** The logo's file name (without .svg) for an adapter, "" when there is none. */
export const logoFor = (adapter: string): string => ADAPTER_LOGOS[adapter.replace(/-acp$/, "")] ?? ""

const ASSETS = new Map<string, { file: string; type: string }>([
  ...Object.entries(LOGOS).map(([name, file]) => [`/assets/agents/${name}.svg`, { file: file as unknown as string, type: "image/svg+xml" }] as const),
  ...Object.entries({
    "jetbrains-mono.woff2": mono,
    "jetbrains-mono-symbols.woff2": monoSymbols,
    "plex-sans.woff2": plex,
    "plex-sans-italic.woff2": plexItalic,
  }).map(([name, file]) => [`/assets/fonts/${name}`, { file: file as unknown as string, type: "font/woff2" }] as const),
  ...Object.entries({
    "icon-192.png": icon192,
    "icon-512.png": icon512,
    "icon-maskable-512.png": iconMaskable,
    "apple-touch-icon.png": appleIcon,
  }).map(([name, file]) => [`/assets/app/${name}`, { file: file as unknown as string, type: "image/png" }] as const),
])

/**
 * What a browser needs to install the page as an app with a window of its own. Served without a key, so it names
 * no project; the installed window is the same origin and finds the key this browser was paired with.
 */
export const WEB_MANIFEST = {
  id: "/",
  name: "Baton",
  short_name: "Baton",
  description: "A team of coding agents, from your browser",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#000000",
  theme_color: "#000000",
  icons: [
    { src: "/assets/app/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/assets/app/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/assets/app/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
}

export const serveManifest = () =>
  new Response(JSON.stringify(WEB_MANIFEST), { headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=86400" } })

export function serveAsset(path: string): Response {
  const a = ASSETS.get(path)
  if (!a) return new Response("not found", { status: 404 })
  return new Response(Bun.file(a.file), {
    headers: { "content-type": a.type, "cache-control": "public, max-age=604800", "x-content-type-options": "nosniff" },
  })
}
