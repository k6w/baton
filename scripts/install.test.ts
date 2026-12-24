/**
 * install.sh and install.ps1 run for real, with a made-up release served from here that holds a fake `baton`: what they
 * ask about voice dictation, and what they tell Baton. The scripts are copies in a temp folder: the shell one's
 * /dev/tty is a file, the PowerShell one can't touch the user's PATH.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

setDefaultTimeout(60_000)

const windows = process.platform === "win32"
const repo = resolve(import.meta.dir, "..")
const dir = mkdtempSync(join(tmpdir(), "baton-installer-"))
const files: Record<string, Uint8Array> = {}
let server: ReturnType<typeof Bun.serve>
const HELP = "baton mcp\n  baton dictation [install|remove|skip]"
const slash = (p: string) => p.replaceAll("\\", "/")

function release(name: string) {
  const data = readFileSync(join(dir, name))
  files[name] = data
  files.SHA256SUMS = new TextEncoder().encode(
    Object.entries(files)
      .filter(([n]) => n !== "SHA256SUMS")
      .map(([n, b]) => `${new Bun.CryptoHasher("sha256").update(b).digest("hex")}  ${n}\n`)
      .join(""),
  )
}
async function out(argv: string[], env: Record<string, string | undefined> = {}, stdin: "ignore" | Blob = "ignore") {
  const p = Bun.spawn(argv, { cwd: dir, env: { ...process.env, ...env }, stdin, stdout: "pipe", stderr: "pipe", windowsHide: true })
  const [a, b, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
  return { text: a + b, code }
}

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (r) => {
      const b = files[new URL(r.url).pathname.split("/").at(-1) as string]
      return b ? new Response(new Uint8Array(b)) : new Response("none", { status: 404 })
    },
  })
  // any machine looks like Linux on x64 to the script
  mkdirSync(join(dir, "bin"))
  writeFileSync(join(dir, "bin", "uname"), '#!/bin/sh\n[ "$1" = -m ] && echo x86_64 || echo Linux\n')
  writeFileSync(join(dir, "bin", "ldd"), "#!/bin/sh\necho glibc\n")
  for (const f of ["uname", "ldd"]) chmodSync(join(dir, "bin", f), 0o755)
  mkdirSync(join(dir, "baton-linux-x64"))
  writeFileSync(
    join(dir, "baton-linux-x64", "baton"),
    `#!/bin/sh
[ "$1" = --help ] && { printf '%s\\n' "$FAKE_HELP"; exit 0; }
[ "$2" = --short ] && { printf '%s\\n' "$FAKE_STATE"; exit 0; }
printf '%s\\n' "$*" >>"$FAKE_LOG"
cat >>"$FAKE_LOG"
[ "$2" = install ] && exit "\${FAKE_EXIT:-0}"
exit 0
`,
  )
  const tar = await out(["tar", "-czf", "baton-linux-x64.tar.gz", "baton-linux-x64"])
  expect(tar).toMatchObject({ code: 0 })
  release("baton-linux-x64.tar.gz")
  if (!windows) return
  mkdirSync(join(dir, "baton-windows-x64"))
  writeFileSync(
    join(dir, "fake.cs"),
    `using System; using System.IO;
class P { static int Main(string[] a) {
  Func<string, string> env = Environment.GetEnvironmentVariable;
  if (a[0] == "--help") { Console.WriteLine(env("FAKE_HELP")); return 0; }
  if (a.Length > 1 && a[1] == "--short") { Console.WriteLine(env("FAKE_STATE")); return 0; }
  File.AppendAllText(env("FAKE_LOG"), string.Join(" ", a) + "\\n");
  return a.Length > 1 && a[1] == "install" ? int.Parse(env("FAKE_EXIT") ?? "0") : 0;
} }`,
  )
  const made = await out([
    ...["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"],
    `$ProgressPreference = "SilentlyContinue"; Add-Type -TypeDefinition (Get-Content -Raw fake.cs) -OutputAssembly baton-windows-x64/baton.exe -OutputType ConsoleApplication; Compress-Archive baton-windows-x64 baton-windows-x64.zip`,
  ])
  expect(made).toMatchObject({ code: 0 })
  release("baton-windows-x64.zip")
})
afterAll(() => {
  server?.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

interface Run {
  /** What `baton dictation --short` says. */
  state?: string
  help?: string
  args?: string[]
  env?: Record<string, string>
  /** What is typed at the terminal; undefined = there is none. */
  typed?: string
  /** `baton dictation install` ends with this. */
  exit?: number
}
let n = 0
function setup(o: Run) {
  const at = join(dir, `run-${++n}`)
  mkdirSync(at)
  const log = join(at, "log")
  return {
    at,
    log: () => (existsSync(log) ? readFileSync(log, "utf8").trim() : ""),
    env: {
      ...{ BATON_VERSION: "9.9.9", BATON_DOWNLOAD_BASE: `http://127.0.0.1:${server.port}`, BATON_INSTALL_DIR: slash(join(at, "to")) },
      ...{ BATON_DICTATION: undefined, CI: undefined, HOME: slash(at), FAKE_LOG: slash(log) },
      ...{ FAKE_HELP: o.help ?? HELP, FAKE_STATE: o.state ?? "missing 681", FAKE_EXIT: String(o.exit ?? 0) },
      ...o.env,
    },
  }
}

const sh = Bun.which("sh")
async function shell(o: Run = {}) {
  const { at, log, env } = setup(o)
  const tty = slash(join(at, "tty"))
  if (o.typed !== undefined) writeFileSync(tty, o.typed)
  const real = readFileSync(join(repo, "install.sh"), "utf8")
  expect(real.split("</dev/tty").length).toBe(3)
  const script = real.replaceAll("</dev/tty", `<"${tty}"`).replaceAll(">/dev/tty", `>>"${tty}.out"`)
  // as `curl | sh` does it: the script itself is the input
  const path = `${join(dir, "bin")}${windows ? ";" : ":"}${process.env.PATH}`
  const r = await out([sh as string, "-s", "--", ...(o.args ?? [])], { ...env, PATH: path, Path: undefined }, new Blob([script]))
  const asked = existsSync(`${tty}.out`) ? readFileSync(`${tty}.out`, "utf8") : ""
  return { ...r, asked, log: log(), installed: existsSync(join(at, "to", "baton")) }
}

test.skipIf(!sh)("install.sh asks once: enter and yes install, no is remembered", async () => {
  const [enter, yes, no] = await Promise.all([shell({ typed: "\n" }), shell({ typed: "Yes\n" }), shell({ typed: "n\n" })])
  for (const r of [enter, yes]) {
    expect(r).toMatchObject({ code: 0, installed: true, log: "dictation install --yes" })
    expect(r.asked).toBe("Install voice dictation (681 MB, runs on this computer)? [Y/n] ")
    // the script went on to its end: Baton did not eat the rest of it
    expect(r.text).toContain("Next: cd into a project")
  }
  expect(no).toMatchObject({ code: 0, installed: true, log: "dictation skip" })
})

test.skipIf(!sh)("install.sh with nobody to ask downloads nothing and says how to add it", async () => {
  const runs = await Promise.all([shell(), shell({ typed: "\n", env: { CI: "true" } }), shell({ typed: "" })])
  for (const r of runs) {
    expect(r).toMatchObject({ code: 0, installed: true, log: "" })
    expect(r.text).toContain("Voice dictation is not installed. To add it (681 MB):  baton dictation install\n")
  }
})

test.skipIf(!sh)("install.sh takes the answer from a flag or the environment, and refuses others before downloading", async () => {
  const cases: [Run, string][] = [
    [{ args: ["--dictation"] }, "dictation install --yes"],
    [{ args: ["--no-dictation"], typed: "y\n" }, "dictation skip"],
    [{ env: { BATON_DICTATION: "YES" } }, "dictation install --yes"],
    [{ env: { BATON_DICTATION: "0" }, typed: "y\n" }, "dictation skip"],
    [{ env: { BATON_DICTATION: "no" }, args: ["--dictation"] }, "dictation install --yes"],
  ]
  for (const [i, r] of (await Promise.all(cases.map(([o]) => shell(o)))).entries())
    expect(r).toMatchObject({ code: 0, asked: "", log: (cases[i] as [Run, string])[1] })
  const wrong = await Promise.all([shell({ args: ["--dictate"] }), shell({ env: { BATON_DICTATION: "maybe" } })])
  for (const r of wrong) expect(r).toMatchObject({ code: 1, installed: false })
})

test.skipIf(!sh)("install.sh: a failed download doesn't fail the install; no question when it's settled or the version has none", async () => {
  const [failed, said] = await Promise.all([shell({ typed: "\n", exit: 1 }), shell({ state: "declined 681", typed: "y\n" })])
  expect(failed).toMatchObject({ code: 0, installed: true })
  expect(failed.text).toMatch(/not installed; Baton itself is[\s\S]*Next: cd/)
  expect(said).toMatchObject({ code: 0, asked: "", log: "" })
  expect(said.text).toContain("baton dictation install")
  const settled: Run[] = [
    { state: "installed" },
    { state: "installed", args: ["--no-dictation"] },
    { state: "unavailable" },
    { help: "baton mcp", args: ["--dictation"] },
  ]
  for (const r of await Promise.all(settled.map((o) => shell({ typed: "y\n", ...o })))) expect(r).toMatchObject({ code: 0, asked: "", log: "" })
})

async function powershell(o: Run = {}) {
  const { at, log, env } = setup(o)
  const real = readFileSync(join(repo, "install.ps1"), "utf8")
  const script = real.replace(/\[Environment\]::SetEnvironmentVariable\("Path".*/, "# not in a test")
  expect(script).not.toBe(real)
  expect(script).not.toContain("SetEnvironmentVariable")
  writeFileSync(join(at, "install.ps1"), script)
  const command = `& ([scriptblock]::Create((Get-Content -Raw '${join(at, "install.ps1")}'))) ${(o.args ?? []).join(" ")}; "exit=$LASTEXITCODE"`
  // `irm | iex`, or the script with parameters
  const how = o.args ? command : `Get-Content -Raw '${join(at, "install.ps1")}' | iex; "exit=$LASTEXITCODE"`
  const r = await out(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", how], env)
  return { ...r, log: log(), installed: existsSync(join(at, "to", "baton.exe")) }
}

test.skipIf(!windows)("install.ps1 on Windows PowerShell: the answers, nobody to ask, a failed download, an older version", async () => {
  const cases: [Run, string, RegExp][] = [
    [{}, "", /Voice dictation is not installed\. To add it \(681 MB\): {2}baton dictation install/],
    [{ args: ["-Dictation"] }, "dictation install --yes", /exit=0/],
    [{ args: ["-NoDictation"] }, "dictation skip", /exit=0/],
    [{ env: { BATON_DICTATION: "yes" }, exit: 1 }, "dictation install --yes", /not installed; Baton itself is[\s\S]*Next: cd[\s\S]*exit=0/],
    [{ env: { BATON_DICTATION: "No" } }, "dictation skip", /exit=0/],
    [{ state: "installed", env: { BATON_DICTATION: "no" } }, "", /exit=0/],
    [{ help: "baton mcp", args: ["-Dictation"] }, "", /exit=0/],
  ]
  // a few at a time: each is a PowerShell of its own
  for (let i = 0; i < cases.length; i += 3)
    await Promise.all(
      cases.slice(i, i + 3).map(async ([o, log, text]) => {
        const r = await powershell(o)
        expect(r).toMatchObject({ code: 0, installed: true, log })
        expect(r.text).toMatch(text)
      }),
    )
  expect(await powershell({ env: { BATON_DICTATION: "maybe" } })).toMatchObject({ code: 1, installed: false })
})
