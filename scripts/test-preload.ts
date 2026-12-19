/**
 * Loaded before every test file (bunfig.toml [test] preload): tests never read the developer's own
 * ~/.claude.json, whose MCP servers would otherwise be merged into every test agent (and its feed).
 * A test that wants one points BATON_CLAUDE_HOME at its own folder.
 */
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

process.env.BATON_CLAUDE_HOME ??= mkdtempSync(join(tmpdir(), "baton-test-home-"))
