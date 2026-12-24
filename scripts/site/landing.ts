/** The landing page (index.html). Copy is plain and specific; the docs carry the details. */
import { agentLogo, esc, footer, GH, head, icon, installBox, MARK, topbar, VERSION } from "./layout.ts"

/** [name, logo file, how Baton drives it] */
const AGENTS: [string, string, string][] = [
  ["Claude Code", "claude-color", "Agent SDK"],
  ["Codex", "openai", "app-server"],
  ["OpenCode", "opencode", "HTTP server"],
  ["Gemini CLI", "gemini-color", "ACP"],
  ["Cursor", "cursor", "ACP"],
  ["GitHub Copilot", "githubcopilot", "ACP"],
  ["Goose", "goose", "ACP"],
  ["Qwen Code", "qwen-color", "ACP"],
  ["Kiro", "kiro", "ACP"],
  ["Cline", "cline", "ACP"],
  ["Kimi", "kimi-color", "ACP"],
  ["Junie", "junie-color", "ACP"],
  ["Mistral Vibe", "mistral-color", "ACP"],
  ["Amp", "amp", "stream-json"],
]

// ── the score: one run of a team, drawn like a conductor's score ──
// Rows are parts (you, the lead, three workers); columns are the four measures of a run.
// x is a percentage of the score's width, row is the part. `on` marks the baton's path.
/** `up`: the baton leaves this note vertically first (so it doesn't cross later labels). */
type Note = { row: number; x: number; text: string; on?: boolean; kind?: "ask" | "ok" | "no"; up?: boolean }
const PARTS = ["you", "lead", "claude-1", "codex-1", "gemini-1"]
const NOTES: Note[] = [
  { row: 0, x: 1.5, text: "fix the login redirect, add a test", on: true },
  { row: 1, x: 7, text: "plans 3 tasks, spawns 3 workers", on: true },
  { row: 2, x: 27, text: "edits src/auth.ts", on: true },
  { row: 3, x: 25, text: "edits README.md" },
  { row: 4, x: 29, text: "writes auth.test.ts" },
  { row: 3, x: 38.5, text: "wants to run bun add zod", kind: "ask" },
  { row: 0, x: 41, text: "approves from the inbox" },
  { row: 2, x: 43, text: "check: bun test", on: true, kind: "ok" },
  { row: 4, x: 58, text: "reviews claude-1: approve", on: true, kind: "ok", up: true },
  { row: 2, x: 63, text: "reviews gemini-1: one change", kind: "no" },
  { row: 1, x: 76, text: "merges, one at a time", on: true, up: true },
  { row: 0, x: 84, text: "3 merged, undo kept", on: true },
]
const ROW = 64 // px per part

function score(): string {
  const notes = NOTES.filter((n) => n.text)
  const path = notes.filter((n) => n.on)
  const h = PARTS.length * ROW
  const y = (n: Note) => n.row * ROW + ROW / 2
  // the baton's path: elbows along the staff lines, with rounded corners (x is %, y is px)
  const rx = 0.7
  const ry = 9
  let d = ""
  path.forEach((n, i) => {
    if (i === 0) {
      d += `M${n.x} ${y(n)}`
      return
    }
    const p = path[i - 1] as Note
    const [x0, y0, x1, y1] = [p.x, y(p), n.x, y(n)]
    if (y0 === y1) d += ` L${x1} ${y1}`
    else if (p.up) {
      const s = Math.sign(y1 - y0)
      d += ` L${x0} ${y1 - s * ry} Q${x0} ${y1} ${x0 + rx} ${y1} L${x1} ${y1}`
    } else {
      const s = Math.sign(y1 - y0)
      d += ` L${x1 - rx} ${y0} Q${x1} ${y0} ${x1} ${y0 + s * ry} L${x1} ${y1}`
    }
  })
  const glyph = (n: Note) => (n.kind === "ask" ? "?" : n.kind === "ok" ? "✓" : n.kind === "no" ? "↺" : "")
  return `<figure class="score" aria-labelledby="score-cap">
<div class="score-scroll" tabindex="0" aria-label="A run, drawn as a score">
<div class="score-in" style="--rows:${PARTS.length};--row:${ROW}px">
<ol class="bars" aria-hidden="true"><li><b>1</b> plan</li><li><b>2</b> build</li><li><b>3</b> review</li><li><b>4</b> merge</li></ol>
<ul class="parts">${PARTS.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>
<div class="staff">
<svg class="path" viewBox="0 0 100 ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${d}" pathLength="1" vector-effect="non-scaling-stroke"/></svg>
<ol class="notes">${notes
    .map(
      (n) =>
        `<li class="note${n.on ? " on" : ""}${n.kind ? ` ${n.kind}` : ""}" style="left:${n.x}%;top:${y(n)}px"><span class="dot" aria-hidden="true">${glyph(n)}</span><span class="t"><span class="sr">${esc(PARTS[n.row] ?? "")}: </span>${esc(n.text)}</span></li>`,
    )
    .join("")}</ol>
</div></div></div>
<figcaption id="score-cap">One run, read left to right. The orange line is the baton: who holds the work at each moment.<span class="hint"> Scroll sideways to see the whole run.</span></figcaption>
</figure>`
}

const MEASURES: [string, string, string, string][] = [
  ["1", "Plan", "You describe the task once. The lead agent splits it, picks an agent and model for each part, and starts the workers.", "concepts.html"],
  [
    "2",
    "Build",
    "Each worker edits its own git worktree, a private copy of your repo. Workers claim files and message each other so they don’t collide.",
    "workspaces.html",
  ],
  [
    "3",
    "Review",
    "A worker’s acceptance check has to pass. Then an agent from a different vendor reads the diff and approves it or asks for changes.",
    "roles.html",
  ],
  ["4", "Merge", "Approved branches land through a merge queue, one at a time, with your tests in front. Every merge can be undone.", "workspaces.html"],
]

/** [title, keys or command, text, doc] */
type Row = [string, string, string, string]
const CONTROL: Row[] = [
  [
    "One inbox",
    "ctrl+a",
    "Approvals, questions agents ask you, plans to sign off, stuck agents and merge conflicts collect in one list. Approve with one key.",
    "tui.html",
  ],
  [
    "Budgets",
    "budget.run_usd",
    "Spend limits per run and per agent, and a cap on how many agents run. Past the soft cap the lead has to ask you.",
    "configuration.html",
  ],
  ["Deny rules", "action = deny", "Rules that refuse matching commands and edits for every agent, in every mode, yolo included.", "configuration.html"],
  [
    "Hunk by hunk",
    "ctrl+d",
    "Read every worker’s diff before it merges. Accept or reject single hunks; a rejected one is reverted in the worker’s copy and the worker is told.",
    "workspaces.html",
  ],
]
const TEAM: Row[] = [
  ["Roles", "role: tester", "Tester, reviewer, debugger, security, frontend or your own. Read-only roles can’t edit files.", "roles.html"],
  [
    "Skills and notes",
    ".baton/skills",
    "Fourteen built-in skills, from debugging and code review to UI testing, plus your own, reach every agent. Facts the team learns go into notes that new workers start with.",
    "roles.html",
  ],
  ["Done means", "done_when", "Plan tasks say when they are done and what not to touch. UI work has to come with screenshots that exist.", "workspaces.html"],
  [
    "Review loops",
    "review_loop",
    "A reviewer sends notes back to the author until it approves. The lead gets one result with the verdict history.",
    "orchestration.html",
  ],
  [
    "Track record",
    "pick_agent",
    "Baton records who succeeds at what in this project. The lead uses it to choose, and the cheaper agent wins a tie.",
    "concepts.html",
  ],
]
const REACH: Row[] = [
  [
    "Phone and web",
    "baton web --lan",
    "Scan the QR code to pair your phone. Follow a run, approve, answer questions and send tasks; a phone runs only the commands you allow.",
    "remote.html",
  ],
  ["Headless", "baton run --json", "Run a whole team from a script or CI and read the result as JSON.", "cli.html"],
  ["GitHub", "baton issue 42", "Start from an issue; /pr opens a draft pull request from what merged.", "integrations.html"],
  [
    "MCP, A2A and SDKs",
    "baton mcp",
    "Hand tasks to your team from Claude Desktop, Cursor or another agent, or drive it from TypeScript or Python.",
    "sdk.html",
  ],
]

const keys = (s: string) =>
  s.includes("+")
    ? `<span class="k">${s
        .split("+")
        .map((k) => `<kbd>${esc(k)}</kbd>`)
        .join(" + ")}</span>`
    : `<code>${esc(s)}</code>`
const rows = (list: Row[]) =>
  `<dl class="ref">${list.map(([t, k, x, href]) => `<div><dt><a href="${href}">${esc(t)}</a>${keys(k)}</dt><dd>${x}</dd></div>`).join("")}</dl>`

const DIAL: [string, string, string][] = [
  ["normal", "◆", "Each agent’s own defaults. Edits are fine, risky commands ask you first."],
  ["auto", "↯", "Agents act on their own. Destructive commands still ask."],
  ["yolo", "▲", "No prompts and no sandbox. Your deny rules still apply."],
  ["ask", "◇", "Every edit and every command waits for you."],
]
const dial = `<fieldset class="dial"><legend>Autonomy, for every agent at once <span>${keys("shift+tab")}</span></legend>
<div class="dial-opts">${DIAL.map(
  ([id, g], i) =>
    `<input type="radio" name="dial" id="dial-${id}"${i === 0 ? " checked" : ""}><label for="dial-${id}"><span aria-hidden="true">${g}</span> ${id}</label>`,
).join("")}</div>
<div class="dial-say">${DIAL.map(([id, , text]) => `<p class="say-${id}">${text}</p>`).join("")}</div></fieldset>`

export const landing = (searchDialog: string) => `${head(
  "Baton: run your coding agents as one team",
  "Baton runs Claude Code, Codex, Gemini, OpenCode and more as one team, from one terminal. A lead plans, workers build in their own git worktrees, other vendors review, and only what passes your tests is merged.",
  "",
)}
<body class="home">${topbar("home")}
<main id="content">
<section class="hero" aria-labelledby="hero-h">
<div class="hero-copy">
<h1 id="hero-h">Claude Code, Codex, Gemini and OpenCode, working as one team in your terminal.</h1>
<div class="hero-side">
<p>Baton gives a lead agent your task. It plans the work and hands each part to a worker in its own git worktree. Workers from other vendors review each change, your tests decide what passes, and you approve what matters from one inbox.</p>
${installBox("top")}
<p class="hero-meta"><a class="go" href="quickstart.html">Read the quickstart ${icon("arrow-right")}</a><span>v${VERSION} · MIT · macOS, Linux, Windows</span></p>
</div>
</div>
<figure class="shot">
<div class="win" data-video="assets/media/demo.mp4"><img src="assets/screenshot.png" alt="The Baton terminal app mid-run: the lead has split a task across Claude, Codex, Gemini and OpenCode workers; their cards show todo checklists, a highlighted diff, code blocks and context gauges, and the bus shows their messages" width="1600" height="1086" fetchpriority="high"></div>
<figcaption><a class="play" href="assets/media/demo.mp4" data-play><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>Play the recording <span>37 s</span></a><span>A real <code>baton demo</code> run: a question answered in the inbox, then review and merge. Simulated agents, so no account and no tokens.</span></figcaption>
</figure>
</section>

<section class="film" aria-labelledby="film-h">
<div class="sec-head"><h2 id="film-h">Baton in 19 seconds</h2><p>One task, from your prompt to merged work.</p></div>
<figure><video src="assets/media/launch.mp4" poster="assets/media/launch-poster.jpg" controls playsinline preload="none" width="1920" height="1080"></video><figcaption>Has sound. Music: “Deep Urban” by Eugenio Mininni, from <a href="https://mixkit.co/free-stock-music/">Mixkit</a>. The app’s screens are real; the agents are simulated.</figcaption></figure>
</section>

<section class="run" aria-labelledby="run-h">
<div class="sec-head"><h2 id="run-h">How a run goes</h2><p>Every task goes through the same four steps. The lead decides who plays when; you can step in at any point.</p></div>
${score()}
<ol class="measures">${MEASURES.map(([n, t, x, href]) => `<li><h3><span>${n}</span>${t}</h3><p>${x}</p><a href="${href}">Read more<span class="sr"> about ${t.toLowerCase()}</span></a></li>`).join("")}</ol>
<figure class="still"><img src="assets/media/tui-timeline.png" alt="The team timeline over the running team: one lane per agent with its tool calls, approvals, messages and merges over time" width="1600" height="1086" loading="lazy"><figcaption><kbd>alt</kbd>+<kbd>l</kbd> shows the run as a timeline, one lane per agent. Enter opens the replay at that moment.</figcaption></figure>
</section>

<section class="charge" aria-labelledby="charge-h">
<div class="sec-head"><h2 id="charge-h">You stay in charge</h2><p>Agents ask before they do anything you haven’t allowed, and one switch sets how much that is.</p></div>
<div class="charge-grid">${dial}${rows(CONTROL)}</div>
<figure class="still"><img src="assets/media/tui-inbox.png" alt="The inbox open over the running team: claude-1 asks which approach to take for the theme tokens, with three numbered options and an Other field; codex-1 waits for approval below it" width="1600" height="1086" loading="lazy"><figcaption><kbd>ctrl</kbd>+<kbd>a</kbd> opens the inbox over the running team. A number key picks an answer, <kbd>a</kbd> allows a request.</figcaption></figure>
</section>

<section class="team" aria-labelledby="team-h">
<div class="sec-head"><h2 id="team-h">Workers get a real brief</h2><p>A worker only knows what it’s told. These decide what it’s told.</p></div>
${rows(TEAM)}
<figure class="still"><img src="assets/media/tui-zoom.png" alt="A zoomed worker: its todo list, tool calls folded to one line, a syntax-highlighted code block in its reply, and the review and merge notes" width="1600" height="1086" loading="lazy"><figcaption><kbd>z</kbd> zooms into one agent: its todo list, folded tool calls, highlighted code, and the review that let it merge.</figcaption></figure>
</section>

<section class="agents" aria-labelledby="agents-h">
<div class="sec-head"><h2 id="agents-h">The agents you already use</h2><p>Baton runs each vendor’s own CLI through its real interface, with your own login. Nothing is re-implemented and no credentials pass through Baton.</p></div>
<ul class="agent-list">${AGENTS.map(([name, logo, how]) => `<li>${agentLogo(logo)}<span>${esc(name)}</span><code>${esc(how)}</code></li>`).join("")}
<li>${MARK.replace('class="mark"', 'class="alogo"')}<span>Baton’s own agent</span><code>any model</code></li></ul>
<p class="agents-more">Also Droid, Auggie, Kilo, Aider and Crush, with presets for Grok and Pi; any ACP agent, any CLI that takes a prompt, and remote A2A agents, from config. <a href="agents.html">Agents and providers</a></p>
</section>

<section class="reach" aria-labelledby="reach-h">
<div class="sec-head"><h2 id="reach-h">Outside the terminal</h2><p>The same team, from other places.</p></div>
<div class="web-shots">
<figure><img src="assets/media/web-desktop.png" alt="The web view in a desktop browser: the inbox with claude-1's question card, its options to pick, the agent list on the left and run totals on the right" width="1600" height="1055" loading="lazy"><figcaption>The web view: answer an agent’s question from the browser.</figcaption></figure>
<figure><img src="assets/media/web-phone.png" alt="The web view on a phone: a working agent's conversation with its to-do list, a message typed to it, and the button that queues it, with steering and stop-and-send in its menu" width="900" height="1791" loading="lazy"><figcaption>On a phone: steer a working agent, or queue for its next turn.</figcaption></figure>
</div>
${rows(REACH)}
</section>

<section class="start" aria-labelledby="start-h">
<h2 id="start-h">Try it with simulated agents first</h2>
<ol class="start-steps">
<li><p>Install Baton. It is one binary in <code>~/.local/bin</code>; the script checks its checksum.</p>${installBox("bottom")}</li>
<li><p>Run the demo. It needs no agents and spends no tokens.</p><div class="install plain"><span class="ps1" aria-hidden="true">$</span><code>baton demo</code><button class="copy" type="button" data-copy="baton demo" aria-label="Copy the demo command">${icon("copy")}</button></div></li>
<li><p>When you’re ready, sign in to one real agent and run <code>baton</code> in your project.</p><a class="go" href="quickstart.html">Quickstart ${icon("arrow-right")}</a></li>
</ol>
<p class="start-links"><a href="${GH}">${icon("github")}Source on GitHub</a><a href="troubleshooting.html">Troubleshooting and FAQ</a></p>
</section>
</main>
${footer}${searchDialog}</body></html>
`
