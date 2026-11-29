/**
 * `baton update`: replace this binary with the latest release (verified against SHA256SUMS), or
 * say how to update when a package manager owns the install (npm, Homebrew) or it runs from source.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { installKind, latestVersion, newer, REPO } from "@batonsh/kernel"
import { BATON_VERSION } from "@batonsh/protocol"
import { installDir, type Runner, type SwapResult, swapInstall } from "./swap.ts"

export { type InstallKind, installKind, latestVersion, newer, REPO } from "@batonsh/kernel"

/** Archive name of this build's platform. */
function archiveName(): string {
  const target = process.env.BATON_TARGET ?? `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
  return target.startsWith("windows") ? `baton-${target}.zip` : `baton-${target}.tar.gz`
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { "user-agent": "baton-update" }, signal: AbortSignal.timeout(300_000) })
  if (!res.ok) throw new Error(`download failed (${res.status}): ${url}`)
  return new Uint8Array(await res.arrayBuffer())
}

export interface UpdateOptions {
  check?: boolean
  version?: string
  log?: (s: string) => void
  /** Where the binary is installed (default: see installDir). */
  installDir?: string
  run?: Runner
}

/** Returns the version now installed (or available, with check). */
export async function update(opts: UpdateOptions = {}): Promise<{ from: string; to: string; updated: boolean; how?: string; swap?: SwapResult }> {
  const log = opts.log ?? console.log
  const kind = installKind()
  const target = opts.version?.replace(/^v/, "") ?? (await latestVersion())
  const from = BATON_VERSION
  if (!opts.version && !newer(target, from)) return { from, to: from, updated: false }
  const how = {
    npm: "npm install -g batonsh@latest   (or: bun add -g batonsh@latest)",
    homebrew: "brew upgrade baton",
    source: "git pull && bun install   (you're running Baton from a checkout)",
    binary: undefined,
  }[kind]
  if (opts.check || how) return { from, to: target, updated: false, how }

  const archive = archiveName()
  const base = `${process.env.BATON_DOWNLOAD_BASE ?? `https://github.com/${REPO}/releases/download`}/v${target}`
  log(`downloading ${archive} (${target})…`)
  const [data, sums] = await Promise.all([download(`${base}/${archive}`), download(`${base}/SHA256SUMS`)])
  const want = new TextDecoder()
    .decode(sums)
    .split("\n")
    .find((l) => l.trim().endsWith(` ${archive}`))
    ?.split(/\s+/)[0]
  if (!want) throw new Error(`${archive} is not listed in the release's SHA256SUMS`)
  const got = new Bun.CryptoHasher("sha256").update(data).digest("hex")
  if (got !== want) throw new Error(`checksum mismatch for ${archive}: expected ${want}, got ${got} — not installed`)

  const tmp = mkdtempSync(join(tmpdir(), "baton-update-"))
  try {
    writeFileSync(join(tmp, archive), data)
    // Windows 10+ ships bsdtar, which also reads zip files
    const unpack = archive.endsWith(".zip") ? (process.platform === "win32" ? ["tar", "-xf", archive] : ["unzip", "-q", archive]) : ["tar", "-xzf", archive]
    const p = Bun.spawnSync(unpack, { windowsHide: true, cwd: tmp, stderr: "pipe" })
    if (p.exitCode !== 0) throw new Error(`could not unpack ${archive}: ${p.stderr.toString()}`)
    const exe = process.platform === "win32" ? "baton.exe" : "baton"
    const fresh = join(tmp, archive.replace(/\.(tar\.gz|zip)$/, ""), exe)
    // the same safe swap as --local: checked before and after, the previous one kept for --rollback
    const swap = swapInstall({ dir: installDir({ dir: opts.installDir }), fresh, expect: target, run: opts.run })
    return { from, to: target, updated: true, swap }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EACCES")
      throw new Error(
        `no permission to replace the binary in ${installDir({ dir: opts.installDir })} — rerun with sudo, or reinstall to a folder you own (install.sh)`,
      )
    throw e
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
