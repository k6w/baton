/**
 * `baton web --install-shortcut` / `--remove-shortcut`: an app entry with Baton's icon that opens the web view
 * without a terminal. Windows: a Start menu .lnk (and one on the desktop with --desktop); macOS: ~/Applications/
 * Baton.app; Linux: a .desktop file. Each runs a small script in the state dir, which runs `baton web --app`.
 *
 * Windows gives every console program a window, so the .lnk goes through Windows Script Host: it starts Baton
 * hidden, waits, and shows a message box when Baton could not say itself what went wrong.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import icnsFile from "../assets/baton.icns" with { type: "file" }
import icoFile from "../assets/baton.ico" with { type: "file" }
import pngFile from "../assets/baton.png" with { type: "file" }
import { appDir, appLog, EXIT_SHOWN } from "./app.ts"

/** What an app started from a menu doesn't get from your shell: where Baton keeps things, and (POSIX) the PATH with your agents. */
const KEEP_ENV = ["BATON_STATE_DIR", "BATON_CONFIG_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "BATON_INSTALL"]

export function keptEnv(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of platform === "win32" ? KEEP_ENV : [...KEEP_ENV, "PATH"]) if (env[k]) out[k] = env[k] as string
  return out
}

/** The command to put in the shortcut: the `baton` on PATH when it is this binary (Homebrew's own path changes with each version). */
export function stableCommand(self: string[], onPath = Bun.which("baton")): string[] {
  const real = (p: string) => {
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }
  const bin = self[0] as string
  return self.length === 1 && onPath && real(onPath) === real(bin) ? [onPath] : self
}

/** JScript for Windows Script Host, in plain ASCII (it reads files in the system's code page). */
export function windowsScript(command: string[], env: Record<string, string>, log: string): string {
  const js = (s: string) => JSON.stringify(s).replace(/[\u007f-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`)
  const line = [...command, "web", "--app"].map((a) => `"${a}"`).join(" ")
  return `// Opens Baton in the browser with no console window. Written by: baton web --install-shortcut
var sh = new ActiveXObject("WScript.Shell");
var env = sh.Environment("Process");
${Object.entries(env)
  .map(([k, v]) => `env(${js(k)}) = ${js(v)};\n`)
  .join("")}var code, why = "";
try {
  code = sh.Run(${js(line)}, 0, true);
} catch (e) {
  code = 1;
  why = "Baton is not where it was when this shortcut was made. Run this again: baton web --install-shortcut\\n\\n" + e.message + "\\n\\n";
}
if (code !== 0 && code !== ${EXIT_SHOWN}) sh.Popup(why + "Baton did not open. Details: " + ${js(log)}, 0, "Baton", 16);
`
}

const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

export function posixScript(command: string[], env: Record<string, string>, log: string, platform: NodeJS.Platform): string {
  const text = `Baton did not open. Details: ${log}`
  const tell =
    platform === "darwin"
      ? `osascript -e 'on run a' -e 'display dialog (item 1 of a) with title "Baton" buttons {"OK"} default button 1' -e 'end run' ${shq(text)}`
      : `notify-send -u critical Baton ${shq(text)} || xmessage ${shq(text)}`
  return `#!/bin/sh
# Opens Baton in the browser. Written by: baton web --install-shortcut
${Object.entries(env)
  .map(([k, v]) => `export ${k}=${shq(v)}\n`)
  .join("")}mkdir -p ${shq(dirname(log))}
${[...command, "web", "--app"].map(shq).join(" ")} >/dev/null 2>>${shq(log)}
code=$?
if [ $code -ne 0 ] && [ $code -ne ${EXIT_SHOWN} ]; then
  ${tell}
fi
`
}

const BUNDLE_ID = "io.github.k6w.baton.launcher"

/** An app folder we made (or none yet): another Baton.app is not ours to replace or delete. */
export function isOurApp(app: string): boolean {
  if (!existsSync(app)) return true
  try {
    return readFileSync(join(app, "Contents", "Info.plist"), "utf8").includes(BUNDLE_ID)
  } catch {
    return false
  }
}

export const infoPlist = (version: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleName</key><string>Baton</string>
  <key>CFBundleExecutable</key><string>Baton</string>
  <key>CFBundleIconFile</key><string>baton</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>LSArchitecturePriority</key><array><string>arm64</string><string>x86_64</string></array>
  <key>LSUIElement</key><true/>
</dict></plist>
`

export function desktopEntry(script: string, icon: string): string {
  // Exec: quoted, with \\ " \` $ escaped; the file's own string rules double each backslash; % is a field code
  const quoted = `"${script
    .replace(/["`$\\]/g, "\\$&")
    .replaceAll("\\", "\\\\")
    .replaceAll("%", "%%")}"`
  return `[Desktop Entry]
Type=Application
Name=Baton
Comment=Your coding agents, in the browser
Exec=/bin/sh ${quoted}
Icon=${icon.replaceAll("\\", "\\\\")}
Terminal=false
Categories=Development;
`
}

function powershell(script: string, env: Record<string, string>): string {
  const p = Bun.spawnSync(
    [
      "powershell.exe",
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `[Console]::OutputEncoding = [Text.Encoding]::UTF8; $ErrorActionPreference = 'Stop'; ${script}`,
    ],
    { windowsHide: true, stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, ...env } },
  )
  if (p.exitCode !== 0) throw new Error(`could not write the shortcut: ${p.stderr.toString().trim().split("\n")[0]}`)
  return p.stdout.toString().trim()
}

interface Places {
  /** Start menu's Programs, ~/Applications, or the applications folder of the XDG data dir. */
  menu: string
  /** Windows only. */
  desktop?: string
}

/** Where entries go. BATON_SHORTCUT_DIR puts them all below one folder (tests). */
function places(): Places {
  const base = process.env.BATON_SHORTCUT_DIR
  if (base) return { menu: join(base, "menu"), desktop: join(base, "desktop") }
  if (process.platform === "darwin") return { menu: join(homedir(), "Applications") }
  if (process.platform !== "win32") return { menu: join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "applications") }
  // the desktop is often redirected (OneDrive): ask Windows
  const [menu, desktop] = powershell("[Environment]::GetFolderPath('Programs'); [Environment]::GetFolderPath('Desktop')", {}).split(/\r?\n/)
  if (!menu) throw new Error("Windows did not say where the Start menu is")
  return { menu, desktop: desktop || undefined }
}

const entryName = () => (process.platform === "win32" ? "Baton.lnk" : process.platform === "darwin" ? "Baton.app" : "baton.desktop")

/** Entries that can exist, whether or not they do. */
function entries(p: Places): string[] {
  return [join(p.menu, entryName()), ...(process.platform === "win32" && p.desktop ? [join(p.desktop, entryName())] : [])]
}

const copyAsset = async (from: unknown, to: string) => void (await Bun.write(to, await Bun.file(from as string).bytes()))

/** Create (or renew) the entries; returns their paths. */
export async function installShortcut(self: string[], version: string, opts: { desktop?: boolean } = {}): Promise<string[]> {
  const dir = appDir()
  mkdirSync(dir, { recursive: true })
  const p = places()
  const command = stableCommand(self)
  const env = keptEnv()
  mkdirSync(p.menu, { recursive: true })
  if (process.platform === "win32") {
    const script = join(dir, "open.js")
    const icon = join(dir, "baton.ico")
    writeFileSync(script, windowsScript(command, env, appLog()))
    await copyAsset(icoFile, icon)
    const [menu, desktop] = entries(p)
    const made = [menu as string, ...(opts.desktop && desktop ? [desktop] : [])]
    for (const lnk of made) {
      mkdirSync(dirname(lnk), { recursive: true })
      powershell(
        '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:BATON_LNK); $s.TargetPath = "$env:SystemRoot\\System32\\wscript.exe"; ' +
          "$s.Arguments = '//Nologo \"' + $env:BATON_LNK_SCRIPT + '\"'; $s.WorkingDirectory = $env:BATON_LNK_DIR; " +
          "$s.IconLocation = $env:BATON_LNK_ICON + ',0'; $s.Description = 'Your coding agents, in the browser'; $s.Save()",
        { BATON_LNK: lnk, BATON_LNK_SCRIPT: script, BATON_LNK_DIR: dir, BATON_LNK_ICON: icon },
      )
    }
    return made
  }
  const script = posixScript(command, env, appLog(), process.platform)
  const entry = join(p.menu, entryName())
  if (process.platform === "darwin") {
    if (!isOurApp(entry)) throw new Error(`${entry} is another app: move it away first`)
    const inside = join(entry, "Contents")
    mkdirSync(join(inside, "MacOS"), { recursive: true })
    mkdirSync(join(inside, "Resources"), { recursive: true })
    writeFileSync(join(inside, "Info.plist"), infoPlist(version))
    writeFileSync(join(inside, "MacOS", "Baton"), script)
    chmodSync(join(inside, "MacOS", "Baton"), 0o755)
    await copyAsset(icnsFile, join(inside, "Resources", "baton.icns"))
  } else {
    const file = join(dir, "open.sh")
    writeFileSync(file, script)
    chmodSync(file, 0o755)
    await copyAsset(pngFile, join(dir, "baton.png"))
    writeFileSync(entry, desktopEntry(file, join(dir, "baton.png")))
  }
  return [entry]
}

/** Remove the entries and what they ran; returns the entries that were there. */
export function removeShortcut(): string[] {
  const gone = entries(places()).filter((e) => existsSync(e) && (process.platform !== "darwin" || isOurApp(e)))
  for (const e of gone) rmSync(e, { recursive: true, force: true })
  for (const f of ["open.js", "open.sh", "baton.ico", "baton.png"]) rmSync(join(appDir(), f), { force: true })
  return gone
}
