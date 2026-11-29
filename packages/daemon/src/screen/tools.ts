/**
 * The screen tools on Baton's bus: a sandboxed headless browser (browser_*) and an off-screen
 * terminal (term_*) per agent. They are the provided way to look at and drive UIs: input goes to
 * the headless page / pseudo-terminal only, never to a real window, and outputs stay in the
 * agent's worktree.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { AgentRuntime, Runtime } from "../runtime.ts"
import { BrowserPage } from "./browser.ts"
import { outputPath } from "./sandbox.ts"
import { frameHtml, frameSize, TermSession } from "./term.ts"

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }
const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] })
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true })

async function guard(fn: () => Promise<ToolResult> | ToolResult): Promise<ToolResult> {
  try {
    return await fn()
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e))
  }
}

/** The agent's worktree (or its cwd in a shared workspace): the screen sandbox root. */
export function screenRoot(rt: Runtime, caller: AgentRuntime): string {
  return rt.state.workspaces.get(caller.info.agentId)?.path ?? caller.info.cwd
}

function sandbox(rt: Runtime, caller: AgentRuntime) {
  const s = rt.config.screen ?? { allow_hosts: [] }
  return { root: screenRoot(rt, caller), allowHosts: s.allow_hosts ?? [], ...(s.browser ? { browser: s.browser } : {}) }
}

const MAX_SCREEN_CHARS = 20_000

export function registerScreenTools(server: McpServer, rt: Runtime, caller: AgentRuntime): void {
  const me = caller.info.agentId
  const target = { selector: z.string().optional().describe("CSS selector"), text: z.string().optional().describe("…or the element's visible text") }

  const page = () => {
    const p = rt.screens.get(me).browser
    if (!p?.open) throw new Error("no page open: call browser_open first")
    return p
  }

  server.registerTool(
    "browser_open",
    {
      description:
        "Open a URL in your own headless browser (off-screen; one per agent, reused). Sandboxed: only http(s)://localhost / 127.0.0.1 and file:// inside your worktree (plus [screen] allow_hosts); every request the page makes is checked too. Use this (not real windows) to look at and drive web UIs.",
      inputSchema: {
        url: z.string().describe("e.g. http://localhost:5173/ or file:///…/index.html"),
        viewport: z.object({ width: z.number().int().min(200).max(4000), height: z.number().int().min(200).max(4000) }).optional(),
      },
    },
    (a) =>
      guard(async () => {
        const sb = sandbox(rt, caller)
        const s = rt.screens.get(me)
        if (!s.browser?.open) {
          const low = rt.lowMemoryNow()
          if (low) return fail(`not starting a browser: ${low}`)
        }
        const p = rt.screens.browser(me, sb)
        const r = await p.openUrl(a.url, a.viewport)
        const blocked = r.blocked.length ? `\nblocked by the sandbox: ${r.blocked.slice(0, 10).join(", ")}${r.blocked.length > 10 ? " …" : ""}` : ""
        return ok(`opened ${r.url}${r.title ? ` — "${r.title}"` : ""}${blocked}`)
      }),
  )

  server.registerTool(
    "browser_screenshot",
    {
      description:
        "Save a PNG of your headless page (viewport, full page, or one element). Returns the file path (under your worktree, default .baton/screens/).",
      inputSchema: {
        path: z.string().optional().describe("Output path inside your worktree (default .baton/screens/page-<time>.png)"),
        fullPage: z.boolean().optional(),
        selector: z.string().optional().describe("Only this element"),
      },
    },
    (a) => guard(async () => ok(await page().screenshot({ path: a.path, fullPage: a.fullPage, selector: a.selector }))),
  )

  server.registerTool("browser_click", { description: "Click an element in your headless page, by CSS selector or visible text.", inputSchema: target }, (a) =>
    guard(async () => ok(await page().click(a))),
  )

  server.registerTool(
    "browser_type",
    {
      description: "Type text into your headless page: into the element given (clicked first), or wherever focus is.",
      inputSchema: {
        text: z.string().describe("What to type"),
        selector: z.string().optional().describe("CSS selector of the field (default: the focused element)"),
      },
    },
    (a) => guard(async () => ok(await page().type(a.text, { selector: a.selector, text: undefined }))),
  )

  server.registerTool(
    "browser_press",
    {
      description: 'Press a key or chord in your headless page: "Enter", "Tab", "Escape", "ArrowDown", "Control+a", "Shift+Tab".',
      inputSchema: { key: z.string() },
    },
    (a) => guard(async () => ok(await page().press(a.key))),
  )

  server.registerTool(
    "browser_eval",
    { description: "Evaluate JavaScript in your headless page (awaits promises); returns the JSON result.", inputSchema: { js: z.string() } },
    (a) =>
      guard(async () => {
        const v = await page().evaluate(a.js)
        const s = v === undefined ? "undefined" : JSON.stringify(v, null, 2)
        return ok(s.length > MAX_SCREEN_CHARS ? `${s.slice(0, MAX_SCREEN_CHARS)}\n… (cut)` : s)
      }),
  )

  server.registerTool("browser_close", { description: "Close your headless browser (frees its memory).", inputSchema: {} }, () =>
    guard(async () => ok((await rt.screens.closeBrowser(me)) ? "browser closed" : "no browser was open")),
  )

  server.registerTool(
    "term_run",
    {
      description:
        "Start a program in your own off-screen pseudo-terminal (cwd: your worktree). Replaces the one you had. Then term_send keys, term_screen to read it, term_screenshot for a PNG. Use this to test TUIs (Baton's own or any terminal program) instead of driving real terminal windows.",
      inputSchema: {
        command: z.string().describe("Shell command, e.g. `bun run packages/cli/src/main.ts` or `python app.py`"),
        cols: z.number().int().min(20).max(400).optional(),
        rows: z.number().int().min(5).max(200).optional(),
      },
    },
    (a) =>
      guard(async () => {
        await rt.screens.closeTerm(me)
        const t = new TermSession({ command: a.command, cwd: screenRoot(rt, caller), cols: a.cols, rows: a.rows })
        rt.screens.get(me).term = t
        await t.settle({ settleMs: 400, timeoutMs: 5000 })
        return ok(`started (${t.screen.cols}×${t.screen.rows})${t.running ? "" : `, already exited with ${t.exitCode}`}\n\n${t.screen.text()}`)
      }),
  )

  const term = () => {
    const t = rt.screens.get(me).term
    if (!t) throw new Error("no terminal: call term_run first")
    return t
  }

  server.registerTool(
    "term_send",
    {
      description:
        'Send keys to your off-screen terminal only: text as typed plus named keys in braces, e.g. "q", "hello{Enter}", "{Ctrl+C}", "{Up}{Up}{Enter}", "{Tab}", "{Esc}", "{F5}"; "{{}" is a literal "{". Returns the screen after it settles.',
      inputSchema: {
        keys: z.string(),
        wait_ms: z.number().int().min(0).max(30_000).optional().describe("Quiet time to wait for before reading (default 250)"),
      },
    },
    (a) =>
      guard(async () => {
        const t = term()
        t.send(a.keys)
        await t.settle({ settleMs: a.wait_ms ?? 250, timeoutMs: Math.max(5000, (a.wait_ms ?? 0) * 2) })
        return ok(`${t.running ? "" : `(exited with ${t.exitCode})\n`}${t.screen.text()}`)
      }),
  )

  server.registerTool(
    "term_screen",
    {
      description: "The current text frame of your off-screen terminal. `wait_for`: wait (up to timeout_s) until this text shows up.",
      inputSchema: { wait_for: z.string().optional(), timeout_s: z.number().min(0).max(120).optional() },
    },
    (a) =>
      guard(async () => {
        const t = term()
        const found = await t.settle({ waitFor: a.wait_for, timeoutMs: (a.timeout_s ?? 5) * 1000 })
        const s = t.screen
        const head = `${s.cols}×${s.rows}, cursor ${s.y + 1}:${s.x + 1}${t.running ? "" : `, exited with ${t.exitCode}`}${found ? "" : `, "${a.wait_for}" not seen yet`}`
        const text = s.text()
        return ok(`${head}\n\n${text.length > MAX_SCREEN_CHARS ? `${text.slice(0, MAX_SCREEN_CHARS)}\n… (cut)` : text}`)
      }),
  )

  server.registerTool(
    "term_screenshot",
    {
      description:
        "Save a PNG of your off-screen terminal, drawn in the Baton theme (needs a Chromium-family browser). Returns the file path (under your worktree).",
      inputSchema: { path: z.string().optional().describe("Output path inside your worktree (default .baton/screens/term-<time>.png)") },
    },
    (a) =>
      guard(async () => {
        const t = term()
        const root = screenRoot(rt, caller)
        const file = outputPath(root, a.path, "term", "png")
        const low = rt.lowMemoryNow()
        if (low) return fail(`not starting a browser to draw it: ${low}; term_screen gives the text frame`)
        await t.settle({ timeoutMs: 2000 })
        // a throwaway browser: the agent's own page (if any) stays as it was
        const r = new BrowserPage(sandbox(rt, caller))
        try {
          await r.renderHtml(frameHtml(t.screen, t.screen.title || t.command), frameSize(t.screen.cols, t.screen.rows), file)
        } finally {
          await r.close()
        }
        return ok(file)
      }),
  )

  server.registerTool("term_close", { description: "Stop the program in your off-screen terminal and close it.", inputSchema: {} }, () =>
    guard(async () => ok((await rt.screens.closeTerm(me)) ? "terminal closed" : "no terminal was open")),
  )
}
