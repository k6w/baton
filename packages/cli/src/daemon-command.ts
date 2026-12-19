/** How a daemon for a person's session is started: `--session` makes it stop with that session (see daemon.ts). */
export function sessionDaemonArgv(base: string[], root: string): string[] {
  return [...base, "daemon", "--root", root, "--session"]
}
