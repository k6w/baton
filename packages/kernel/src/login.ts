/** An agent's own sign-in command, as `baton login` and the app's `/login` run it. */
export function loginCommand(a: { login?: string[]; authHint?: string }): string[] | undefined {
  // from detect, else the command named in its hint ("run `cursor-agent login`")
  if (a.login?.length) return a.login
  const m = /`([^`]+)`/.exec(a.authHint ?? "")
  if (!m || /^baton\b/.test(m[1]!)) return undefined
  return m[1]!.split(/\s+/)
}
