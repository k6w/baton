import { expect, test } from "bun:test"
import { JobObject, jobObjectsAvailable, terminateProcess } from "./jobobject.ts"
import { IS_WINDOWS } from "./proc.ts"

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const waitFor = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (cond()) return true
    await Bun.sleep(100)
  }
  return cond()
}

/** cmd waits a moment (so it is in the job first), then `start`s a program and exits: the program is detached. */
const detaching = () =>
  Bun.spawn(["cmd.exe", "/d", "/c", 'ping -n 2 127.0.0.1 >nul & start "" /b ping -n 60 127.0.0.1'], {
    // cmd's own quoting, not CreateProcess escapes
    windowsVerbatimArguments: true,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  })

test.skipIf(!IS_WINDOWS)(
  "a program started with cmd /c start is still listed in the job, and can be ended",
  async () => {
    expect(jobObjectsAvailable()).toBe(true)
    const job = JobObject.create()
    if (!job) throw new Error("no job")
    try {
      const cmd = detaching()
      expect(job.assign(cmd.pid)).toBe(true)
      expect(job.roots()).toEqual([cmd.pid])
      await cmd.exited
      // the tree is gone (its root exited); the detached program is not
      expect(await waitFor(() => job.pids().some((p) => p !== cmd.pid))).toBe(true)
      const left = job.pids().filter((p) => p !== cmd.pid)
      expect(left.length).toBeGreaterThan(0)
      for (const p of left) expect(alive(p)).toBe(true)
      for (const p of left) expect(terminateProcess(p)).toBe(true)
      expect(await waitFor(() => job.pids().length === 0)).toBe(true)
    } finally {
      job.terminate()
      job.close()
    }
  },
  30_000,
)

test.skipIf(!IS_WINDOWS)(
  "terminate ends everything in the job",
  async () => {
    const job = JobObject.create()
    if (!job) throw new Error("no job")
    const cmd = detaching()
    job.assign(cmd.pid)
    await cmd.exited
    expect(await waitFor(() => job.pids().length > 0)).toBe(true)
    const left = job.pids()
    expect(job.terminate()).toBe(true)
    expect(await waitFor(() => left.every((p) => !alive(p)))).toBe(true)
    job.close()
    expect(job.closed).toBe(true)
    expect(job.pids()).toEqual([])
  },
  30_000,
)

test.skipIf(!IS_WINDOWS)(
  "closing the job leaves its programs running",
  async () => {
    const job = JobObject.create()
    if (!job) throw new Error("no job")
    const cmd = detaching()
    job.assign(cmd.pid)
    await cmd.exited
    expect(await waitFor(() => job.pids().length > 0)).toBe(true)
    const left = job.pids()
    job.close()
    await Bun.sleep(300)
    try {
      for (const p of left) expect(alive(p)).toBe(true)
    } finally {
      for (const p of left) terminateProcess(p)
    }
  },
  30_000,
)

test("assign fails gracefully for a pid that isn't there (and off Windows)", () => {
  const job = JobObject.create()
  if (!IS_WINDOWS) {
    expect(job).toBeUndefined()
    expect(terminateProcess(123)).toBe(false)
    return
  }
  expect(job?.assign(0)).toBe(false)
  expect(job?.assign(0x7ffffff0)).toBe(false)
  job?.close()
})
