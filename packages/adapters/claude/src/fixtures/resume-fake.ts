/**
 * Fake `claude` for resume tests: like the real CLI, `--resume <id>` only finds a transcript in
 * the cwd's project folder (`$CLAUDE_CONFIG_DIR/projects/<slug>/<id>.jsonl`); otherwise it fails
 * the way Claude Code does. Everything else is the stream-json fake CLI. Each argv is appended
 * to $FAKE_ARGV_LOG.
 */
import { appendFileSync, existsSync, realpathSync } from "node:fs"
import { join } from "node:path"

const argv = process.argv.slice(2)
if (process.env.FAKE_ARGV_LOG) appendFileSync(process.env.FAKE_ARGV_LOG, `${JSON.stringify(argv)}\n`)
const eq = argv.find((a) => a.startsWith("--resume="))
const i = argv.indexOf("--resume")
const id = eq ? eq.slice("--resume=".length) : i >= 0 ? argv[i + 1] : undefined
if (id) {
  const slug = realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g, "-")
  if (!existsSync(join(process.env.CLAUDE_CONFIG_DIR ?? "", "projects", slug, `${id}.jsonl`))) {
    process.stderr.write(`No conversation found with session ID: ${id}\n`)
    process.exit(1)
  }
}
await import("../../../stream-json/src/fixtures/fake-cli.ts")
