/**
 * Run the test suite; rerun every failing test file alone and say which failures are FLAKY (pass alone,
 * typically timeouts under load) and which are really FAILING.
 *
 *   bun scripts/test-flaky.ts [bun test args…]            # same as `bun run test:ci`
 *   bun scripts/test-flaky.ts --cmd "pytest -q" --rerun "pytest -q {file}"   # any other runner
 *
 * Own options (everything else goes to `bun test`):
 *   --strict          exit non-zero for flaky tests too
 *   --report <path>   JSON report            (default .baton/test-report.json)
 *   --history <path>  flaky-test history     (default .baton/flaky-history.json)
 *   --reruns <n>      isolated attempts per failing file; the test is FAILING only if every one fails (default 1)
 *   --cmd / --rerun   custom test command / per-file rerun command containing {file}
 *
 * A custom runner's failures are recognised from `(fail) name` or TAP `not ok N - name` lines.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import {
  type Classified,
  classify,
  emptyHistory,
  type Failure,
  failingFiles,
  frequentlyFlaky,
  parseFailures,
  parseHistory,
  recordRun,
  renderMarkdown,
  renderSummary,
} from "./test-flaky-lib.ts"

export interface Options {
  strict: boolean
  report: string
  history: string
  reruns: number
  cmd?: string
  rerun?: string
  passthrough: string[]
}

export function parseArgs(argv: string[]): Options {
  const o: Options = { strict: false, report: ".baton/test-report.json", history: ".baton/flaky-history.json", reruns: 1, passthrough: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    const val = () => argv[++i] ?? ""
    if (a === "--strict") o.strict = true
    else if (a === "--report") o.report = val()
    else if (a === "--history") o.history = val()
    else if (a === "--reruns") o.reruns = Math.max(1, Number(val()) || 1)
    else if (a === "--cmd") o.cmd = val()
    else if (a === "--rerun") o.rerun = val()
    else o.passthrough.push(a)
  }
  return o
}

/** Run a command, echoing its output live and returning it (stdout and stderr merged). */
async function run(argv: string[]): Promise<{ code: number; output: string }> {
  const proc = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe", env: process.env })
  let output = ""
  const pump = async (stream: ReadableStream<Uint8Array>, sink: NodeJS.WriteStream) => {
    const dec = new TextDecoder()
    for await (const chunk of stream) {
      const text = dec.decode(chunk, { stream: true })
      output += text
      sink.write(text)
    }
  }
  await Promise.all([pump(proc.stdout, process.stdout), pump(proc.stderr, process.stderr)])
  return { code: await proc.exited, output }
}

const shell = (cmd: string): string[] => (process.platform === "win32" ? ["cmd", "/c", cmd] : ["sh", "-c", cmd])
const quote = (s: string) => (process.platform === "win32" ? `"${s.replaceAll('"', '\\"')}"` : `'${s.replaceAll("'", "'\\''")}'`)

async function main() {
  const o = parseArgs(process.argv.slice(2))
  const bunTest = (extra: string[]) => [process.execPath, "test", ...extra]
  const first = o.cmd ? await run(shell(o.cmd)) : await run(bunTest(o.passthrough))
  const failures = parseFailures(first.output)

  if (first.code === 0 && failures.length === 0) return finish(o, [], 0)
  if (failures.length === 0) {
    // crashed before any test reported (compile error, bad args...): nothing to rerun
    console.log(`\ntest command exited ${first.code} without reporting a failed test`)
    return finish(o, [], first.code || 1)
  }

  const files = failingFiles(failures)
  console.log(`\n${failures.length} failing test(s) in ${files.length} file(s); rerunning each file alone...`)

  /** Failures that remain after up to `reruns` isolated attempts (a file that passes once is clean). */
  const rerunOne = async (file: string | undefined): Promise<Failure[]> => {
    let last: Failure[] = []
    for (let n = 0; n < o.reruns; n++) {
      const argv = o.rerun
        ? shell(file ? o.rerun.replaceAll("{file}", quote(file)) : o.rerun)
        : file
          ? bunTest([file])
          : o.cmd
            ? shell(o.cmd)
            : bunTest(o.passthrough)
      const r = await run(argv)
      const f = parseFailures(r.output)
      // exiting non-zero without naming a failed test is not a pass
      last = r.code !== 0 && f.length === 0 ? failures.filter((x) => !file || x.file === file) : f
      if (last.length === 0) return []
    }
    return last
  }

  const rerunFailures: Failure[] = []
  const rerunFiles: string[] = []
  for (const file of files) {
    console.log(`\n--- rerun ${file} ---`)
    rerunFiles.push(file)
    rerunFailures.push(...(await rerunOne(file)))
  }
  if (failures.some((f) => !f.file)) {
    // failures the runner did not attribute to a file: rerun the whole command once more
    console.log("\n--- rerun (whole command) ---")
    rerunFiles.push("")
    rerunFailures.push(...(await rerunOne(undefined)))
  }

  const results = classify(failures, rerunFailures, rerunFiles)
  const anyFailing = results.some((r) => r.verdict === "FAILING")
  const anyFlaky = results.some((r) => r.verdict === "FLAKY")
  return finish(o, results, anyFailing || (o.strict && anyFlaky) ? 1 : 0)
}

function finish(o: Options, results: Classified[], code: number): never {
  let history = emptyHistory()
  try {
    if (existsSync(o.history)) history = parseHistory(readFileSync(o.history, "utf8"))
  } catch {}
  history = recordRun(history, results)
  const frequent = frequentlyFlaky(history)
  try {
    for (const p of [o.history, o.report]) mkdirSync(dirname(p), { recursive: true })
    writeFileSync(o.history, `${JSON.stringify(history, null, 2)}\n`)
    const report = {
      at: new Date().toISOString(),
      exitCode: code,
      strict: o.strict,
      failing: results.filter((r) => r.verdict === "FAILING"),
      flaky: results.filter((r) => r.verdict === "FLAKY"),
      frequentlyFlaky: frequent,
    }
    writeFileSync(o.report, `${JSON.stringify(report, null, 2)}\n`)
  } catch (e) {
    console.error(`could not write report: ${e}`)
  }
  console.log(renderSummary(results, frequent))
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary) {
    try {
      appendFileSync(summary, renderMarkdown(results, frequent))
    } catch {}
  }
  process.exit(code)
}

if (import.meta.main) await main()
