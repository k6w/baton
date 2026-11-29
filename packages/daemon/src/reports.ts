/**
 * Long reports from workers (read-only ones especially: they can't write files, and a long final
 * answer gets clipped on the bus). submit_report stores the markdown under
 * .baton/reports/<runId>/; the worker's result links it and the lead reads it with read_report.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { projectPaths } from "@batonsh/kernel"

export interface StoredReport {
  id: string
  title: string
  path: string
  bytes: number
}

/** Max report size (bytes). */
export const REPORT_MAX = 512 * 1024

export function reportsDir(projectRoot: string, runId: string): string {
  return join(projectPaths(projectRoot).dir, "reports", runId.replace(/[^\w.-]/g, "_"))
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "report"

export function saveReport(projectRoot: string, runId: string, author: string, title: string, markdown: string): StoredReport {
  const text = markdown.trim()
  if (!text) throw new Error("the report is empty")
  if (Buffer.byteLength(text, "utf8") > REPORT_MAX) throw new Error(`the report is over ${REPORT_MAX / 1024} KB — split it or summarise`)
  const dir = reportsDir(projectRoot, runId)
  mkdirSync(dir, { recursive: true })
  const base = `${slug(author)}-${slug(title)}`
  let id = base
  for (let n = 2; existsSync(join(dir, `${id}.md`)); n++) id = `${base}-${n}`
  const path = join(dir, `${id}.md`)
  const body = `# ${title.trim() || "Report"}\n\n_by ${author}_\n\n${text}\n`
  writeFileSync(path, body)
  return { id, title: title.trim() || "Report", path, bytes: Buffer.byteLength(body, "utf8") }
}

export function readReport(projectRoot: string, runId: string, id: string): string | undefined {
  const safe = id.replace(/\.md$/, "")
  if (!/^[\w.-]+$/.test(safe)) return undefined
  const p = join(reportsDir(projectRoot, runId), `${safe}.md`)
  return existsSync(p) ? readFileSync(p, "utf8") : undefined
}

export function listReports(projectRoot: string, runId: string): string[] {
  const dir = reportsDir(projectRoot, runId)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3))
    .sort()
}

/** The lines a worker's result carries for its reports: short ones inline, long ones linked. */
export function reportLines(reports: StoredReport[], inlineMax: number, read: (id: string) => string | undefined): string {
  return reports
    .map((r) => {
      const link = `report "${r.title}" (${r.bytes} bytes): read_report("${r.id}") · ${r.path}`
      const text = r.bytes <= inlineMax ? read(r.id) : undefined
      return text ? `\n${link}\n${text.trim()}` : `\n${link}`
    })
    .join("\n")
}
