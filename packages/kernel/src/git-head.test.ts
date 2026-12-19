import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { gitBranch, gitInfo } from "./project.ts"

const git = (cwd: string, ...args: string[]) => {
  const r = Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(r.stderr.toString())
  return r.stdout.toString().trim()
}

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "baton-head-"))
  git(dir, "init", "-q", "-b", "feature/x")
  git(dir, "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "one")
  return dir
}

describe("gitBranch (no git process)", () => {
  test("says what git says: a branch, from a subfolder too", () => {
    const dir = repo()
    mkdirSync(join(dir, "sub"))
    expect(gitBranch(dir)).toBe("feature/x")
    expect(gitBranch(join(dir, "sub"))).toBe(gitInfo(dir).branch as string)
  })

  test("a detached HEAD is HEAD, like git rev-parse --abbrev-ref", () => {
    const dir = repo()
    git(dir, "checkout", "-q", "--detach")
    expect(gitBranch(dir)).toBe("HEAD")
    expect(gitInfo(dir).branch).toBe("HEAD")
  })

  test("a linked worktree (.git is a file) has its own branch", () => {
    const dir = repo()
    const wt = join(mkdtempSync(join(tmpdir(), "baton-head-wt-")), "wt")
    git(dir, "worktree", "add", "-q", "-b", "other", wt)
    expect(gitBranch(wt)).toBe("other")
  })

  test("not a repository: no branch", () => {
    const dir = mkdtempSync(join(tmpdir(), "baton-head-none-"))
    writeFileSync(join(dir, "f"), "")
    // (tmpdir itself is not inside a repo)
    expect(gitBranch(dir)).toBe(gitInfo(dir).isRepo ? gitInfo(dir).branch : undefined)
  })
})

describe("defaultUser", () => {
  /** defaultUser() in a fresh process with this HOME, outside any repository, and no git on PATH. */
  const userIn = (home: string, extra: Record<string, string> = {}, cwd = mkdtempSync(join(tmpdir(), "baton-user-cwd-"))) => {
    const r = Bun.spawnSync(
      [process.execPath, "-e", `import { defaultUser } from ${JSON.stringify(join(import.meta.dir, "project.ts"))}; console.log(defaultUser())`],
      {
        cwd,
        env: { HOME: home, USER: "os-user", PATH: "/nonexistent", XDG_CONFIG_HOME: join(home, ".config"), ...extra },
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    return r.stdout.toString().trim()
  }

  test("reads user.name from the global git config without running git", () => {
    const home = mkdtempSync(join(tmpdir(), "baton-user-"))
    writeFileSync(join(home, ".gitconfig"), '[core]\n\teditor = vim\n[user]\n\temail = d@x\n\tname = "Dana Q"\n')
    expect(userIn(home)).toBe("Dana Q")
  })

  test("the XDG config counts too; nothing configured → the OS user", () => {
    const home = mkdtempSync(join(tmpdir(), "baton-user-"))
    mkdirSync(join(home, ".config", "git"), { recursive: true })
    writeFileSync(join(home, ".config", "git", "config"), "[user]\nname = Xdg Person\n")
    expect(userIn(home)).toBe("Xdg Person")
    expect(userIn(mkdtempSync(join(tmpdir(), "baton-user-")))).toBe("os-user")
  })

  test("in a linked worktree, the repository's own user.name wins (from the common dir)", () => {
    const home = mkdtempSync(join(tmpdir(), "baton-user-"))
    writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Global\n")
    const dir = repo()
    git(dir, "config", "user.name", "Local")
    const wt = join(mkdtempSync(join(tmpdir(), "baton-user-wt-")), "wt")
    git(dir, "worktree", "add", "-q", "-b", "w", wt)
    expect(userIn(home, {}, wt)).toBe("Local")
  })

  test("a config with include / includeIf is left to git (it may set another name)", () => {
    const home = mkdtempSync(join(tmpdir(), "baton-user-"))
    const work = join(home, "work")
    mkdirSync(work)
    git(work, "init", "-q")
    writeFileSync(join(home, "work.inc"), "[user]\n\tname = Work Name\n")
    // forward slashes: git config reads a backslash as an escape (Windows paths); gitdir/i: Windows may differ in drive-letter case
    const slashes = (p: string) => p.replaceAll("\\", "/")
    writeFileSync(
      join(home, ".gitconfig"),
      // Windows: a plain include; whether git's gitdir: pattern matches a temp path with 8.3 short names isn't ours to test
      `[user]\n\tname = Home Name\n[${process.platform === "win32" ? "include" : `includeIf "gitdir/i:${slashes(realpathSync(work))}/"`}]\n\tpath = ${slashes(join(home, "work.inc"))}\n`,
    )
    const gitBin = Bun.which("git") as string
    expect(userIn(home, { PATH: dirname(gitBin) }, work)).toBe("Work Name")
  })

  test("an inline comment isn't part of the name; GIT_CONFIG_GLOBAL replaces the global files", () => {
    const home = mkdtempSync(join(tmpdir(), "baton-user-"))
    writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Home # my name\n")
    expect(userIn(home)).toBe("Home")
    const alt = join(home, "alt.gitconfig")
    writeFileSync(alt, "[core]\n\teditor = vi\n")
    expect(userIn(home, { GIT_CONFIG_GLOBAL: alt })).toBe("os-user")
  })
})
