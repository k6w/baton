/**
 * Which of an agent's changed files are really outside its task scope. A warning here goes to the
 * lead and the user, so it only names files nobody would call part of the job: edits to existing
 * files outside the claim. Tests/benches/snapshots of claimed code, new files beside the claim,
 * lockfiles and generated output, and files the task brief itself names are expected.
 */
import { basename, dirname } from "node:path/posix"

/** Minimal glob support: `*` (segment), `**` (any depth), `?`; plain paths match prefixes (dirs). */
export function matchGlob(glob: string, path: string): boolean {
  const g = glob.replace(/^\.\//, "")
  const p = path.replace(/^\.\//, "")
  if (!/[*?]/.test(g)) return p === g || p.startsWith(`${g.replace(/\/$/, "")}/`)
  return new Bun.Glob(g).match(p)
}

export interface ScopeInput {
  files: { path: string; isNew: boolean }[]
  /** Task `files` globs plus the agent's own file claims. */
  claims: string[]
  /** The task's title, description and acceptance text (not its boundaries). */
  brief: string
  /** Nearest package directory (a package.json below the repository root) of a directory; "" when none. */
  packageRoot: (dir: string) => string
}

const LOCKFILES = new Set([
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "npm-shrinkwrap.json",
  "Cargo.lock",
  "go.sum",
  "poetry.lock",
  "uv.lock",
  "Gemfile.lock",
  "composer.lock",
  "Pipfile.lock",
  "flake.lock",
])
const GENERATED_DIRS = ["dist", "build", "coverage", "node_modules", ".next", ".turbo", ".baton", "target"]
const TEST_DIRS = new Set([
  "__tests__",
  "__snapshots__",
  "__fixtures__",
  "__mocks__",
  "fixtures",
  "fixture",
  "snapshots",
  "test",
  "tests",
  "spec",
  "specs",
  "bench",
  "benches",
  "benchmarks",
  "e2e",
])
const TEST_MARK = /\.(test|spec|bench|e2e|stories)(\.|$)/

function isGenerated(p: string): boolean {
  const name = basename(p)
  if (LOCKFILES.has(name) || name.endsWith(".tsbuildinfo") || /\.min\.(js|css)$/.test(name) || /\.(generated|gen)\./.test(name)) return true
  return p.split("/").some((seg) => GENERATED_DIRS.includes(seg))
}

function isTestish(p: string): boolean {
  const name = basename(p)
  return (
    TEST_MARK.test(name) ||
    name.endsWith(".snap") ||
    /_test\.\w+$/.test(name) ||
    /^test_/.test(name) ||
    dirname(p)
      .split("/")
      .some((s) => TEST_DIRS.has(s))
  )
}

/** The code a file belongs to: `x.test.ts` / `x.spec.tsx` / `x.bench.ts` / `x.test.ts.snap` / `x_test.go` → `x`. */
function stem(p: string): string {
  let n = basename(p).replace(/\.snap$/, "")
  n = n.replace(/\.[^.]+$/, "")
  n = n
    .replace(/(\.(test|spec|bench|e2e|stories))+$/, "")
    .replace(/_test$/, "")
    .replace(/^test_/, "")
  return n
}

/** The literal directory a claim covers: its part before the first wildcard segment (a file claim: its folder). */
function claimDir(glob: string): string {
  const parts = glob.replace(/^\.\//, "").replace(/\/$/, "").split("/")
  const lit: string[] = []
  for (const s of parts) {
    if (/[*?]/.test(s)) break
    lit.push(s)
  }
  const last = lit.at(-1) ?? ""
  const isFile = lit.length === parts.length && /\.[^./]+$/.test(last)
  return (isFile ? lit.slice(0, -1) : lit).join("/")
}

function named(brief: string, p: string): boolean {
  if (!brief) return false
  if (brief.includes(p)) return true
  const name = basename(p)
  if (!/\.\w+$/.test(name)) return false
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`(^|[^\\w.-])${esc}($|[^\\w-])`).test(brief)
}

/** The changed files outside the claim, in the order given. */
export function outsideScope(i: ScopeInput): string[] {
  const inside = i.files.filter((f) => i.claims.some((g) => matchGlob(g, f.path)))
  const insidePaths = new Set(inside.map((f) => f.path))
  const owned = new Set<string>([...i.claims.filter((g) => !/[*?]/.test(g)).map((g) => stem(g)), ...inside.map((f) => stem(f.path))])
  const homes = new Set<string>()
  for (const g of i.claims) {
    const dir = claimDir(g)
    if (!dir) continue // a claim at the repository root excuses nothing around it
    homes.add(i.packageRoot(dir) || dir)
  }
  return i.files
    .filter((f) => {
      if (insidePaths.has(f.path) || isGenerated(f.path) || named(i.brief, f.path)) return false
      if (isTestish(f.path) && owned.has(stem(f.path))) return false
      if (f.isNew && [...homes].some((h) => f.path.startsWith(`${h}/`))) return false
      return true
    })
    .map((f) => f.path)
}
