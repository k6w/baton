/**
 * Windows Job Objects (kernel32 via bun:ffi): every agent CLI is put into a job of its own, and
 * whatever it starts inherits the membership — including programs that detach from the process
 * tree (`start`, Start-Process, `cmd /c start`), which a tree kill can't reach. The job only lists
 * them: no KILL_ON_JOB_CLOSE (nothing ends before the user decides) and no breakaway.
 *
 * Every call degrades to "not tracked" instead of throwing: assignment fails when the process is
 * already in a job that forbids nesting, when it has exited, or off Windows.
 */
import { IS_WINDOWS } from "./proc.ts"

const PROCESS_TERMINATE = 0x0001
const PROCESS_SET_QUOTA = 0x0100
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
/** JOBOBJECTINFOCLASS.JobObjectBasicProcessIdList */
const JOB_BASIC_PROCESS_ID_LIST = 3

type Ptr = number | bigint | null

interface Kernel32 {
  CreateJobObjectW(attrs: Ptr, name: Ptr): Ptr
  OpenProcess(access: number, inherit: boolean, pid: number): Ptr
  AssignProcessToJobObject(job: Ptr, proc: Ptr): boolean
  QueryInformationJobObject(job: Ptr, cls: number, info: Uint8Array, len: number, ret: Ptr): boolean
  TerminateJobObject(job: Ptr, code: number): boolean
  TerminateProcess(proc: Ptr, code: number): boolean
  CloseHandle(h: Ptr): boolean
}

let k32: Kernel32 | null | undefined

/** kernel32's functions, loaded once (null off Windows or when FFI is unavailable). */
function kernel32(): Kernel32 | null {
  if (k32 !== undefined) return k32
  k32 = null
  if (!IS_WINDOWS) return k32
  try {
    const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi")
    const { symbols } = dlopen("kernel32.dll", {
      CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
      OpenProcess: { args: [FFIType.u32, FFIType.bool, FFIType.u32], returns: FFIType.ptr },
      AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.bool },
      QueryInformationJobObject: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr], returns: FFIType.bool },
      TerminateJobObject: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.bool },
      TerminateProcess: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.bool },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.bool },
    })
    k32 = symbols as unknown as Kernel32
  } catch {
    k32 = null
  }
  return k32
}

/** Whether Job Objects can be used here (Windows with bun:ffi). */
export function jobObjectsAvailable(): boolean {
  return !!kernel32()
}

/** One job: the processes an agent started, detached or not. */
export class JobObject {
  private handle: Ptr
  private readonly assigned = new Set<number>()
  private readonly refused = new Set<number>()

  private constructor(handle: Ptr) {
    this.handle = handle
  }

  /** A new, unnamed job — undefined where jobs aren't available. */
  static create(): JobObject | undefined {
    const k = kernel32()
    if (!k) return undefined
    try {
      const h = k.CreateJobObjectW(null, null)
      return h ? new JobObject(h) : undefined
    } catch {
      return undefined
    }
  }

  get closed(): boolean {
    return !this.handle
  }

  /**
   * Put a running process into the job (its later children follow). False when that can't be done
   * (exited, access denied, already in a job that forbids nesting); a pid is only tried once.
   */
  assign(pid: number): boolean {
    if (this.assigned.has(pid)) return true
    if (this.refused.has(pid) || !this.handle || !(pid > 0)) return false
    const k = kernel32()
    if (!k) return false
    let ok = false
    try {
      const p = k.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
      if (p) {
        ok = k.AssignProcessToJobObject(this.handle, p)
        k.CloseHandle(p)
      }
    } catch {
      ok = false
    }
    ;(ok ? this.assigned : this.refused).add(pid)
    return ok
  }

  /** Pids put in directly (the roots). */
  roots(): number[] {
    return [...this.assigned]
  }

  /** Every live process in the job right now (detached ones included). */
  pids(): number[] {
    const k = kernel32()
    if (!k || !this.handle) return []
    // NumberOfAssignedProcesses (u32), NumberOfProcessIdsInList (u32), then ULONG_PTR ids
    for (let cap = 256; cap <= 65_536; cap *= 4) {
      const buf = new Uint8Array(8 + cap * 8)
      try {
        const ok = k.QueryInformationJobObject(this.handle, JOB_BASIC_PROCESS_ID_LIST, buf, buf.length, null)
        const view = new DataView(buf.buffer)
        const total = view.getUint32(0, true)
        const listed = view.getUint32(4, true)
        if (!ok && total <= listed) return []
        if (total > listed) continue
        const out: number[] = []
        for (let i = 0; i < listed; i++) out.push(Number(view.getBigUint64(8 + i * 8, true)))
        return out
      } catch {
        return []
      }
    }
    return []
  }

  /** End every process in the job. */
  terminate(code = 1): boolean {
    const k = kernel32()
    if (!k || !this.handle) return false
    try {
      return k.TerminateJobObject(this.handle, code)
    } catch {
      return false
    }
  }

  /** Let go of the job: its processes keep running (no KILL_ON_JOB_CLOSE). */
  close(): void {
    const k = kernel32()
    if (k && this.handle)
      try {
        k.CloseHandle(this.handle)
      } catch {}
    this.handle = null
  }
}

/** End one process (not its tree) right away. False when it couldn't be opened or ended. */
export function terminateProcess(pid: number, code = 1): boolean {
  const k = kernel32()
  if (!k || !(pid > 0)) return false
  try {
    const p = k.OpenProcess(PROCESS_TERMINATE, false, pid)
    if (!p) return false
    const ok = k.TerminateProcess(p, code)
    k.CloseHandle(p)
    return ok
  } catch {
    return false
  }
}
