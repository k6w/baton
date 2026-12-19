import { describe, expect, test } from "bun:test"
import { sessionDaemonArgv } from "./daemon-command.ts"
import { installedDaemonCommand } from "./update-local.ts"

describe("daemons started for a session", () => {
  test("carry --session, so closing the window stops them", () => {
    expect(sessionDaemonArgv(["/bin/baton"], "/p")).toEqual(["/bin/baton", "daemon", "--root", "/p", "--session"])
  })
  test("`baton update` restarts them session-bound too", () => {
    expect(installedDaemonCommand("/bin/baton", "/p")).toEqual(["/bin/baton", "daemon", "--root", "/p", "--session"])
  })
})
