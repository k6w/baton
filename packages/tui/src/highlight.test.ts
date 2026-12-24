import { afterAll, expect, test } from "bun:test"
import { loadTheme } from "@batonsh/themes"
import {
  BoundedCache,
  disableTreeSitter,
  enableTreeSitter,
  fromHighlights,
  highlightCode,
  highlightStats,
  highlightVersion,
  langFromPath,
  normalizeLang,
  syntaxColors,
  tokenize,
} from "./highlight.ts"
import { codeBlock, renderMarkdown } from "./markdown.ts"

const t = loadTheme("github-dark")
const c = syntaxColors(t)
/** text → kind, for the non-plain tokens. */
const kinds = (code: string, lang: string) =>
  (tokenize(code, lang) ?? []).filter((x) => x.kind !== "plain" && x.kind !== "punct").map((x) => `${code.slice(x.start, x.end)}:${x.kind}`)

afterAll(() => disableTreeSitter())

test("language names and file extensions", () => {
  expect(normalizeLang("TypeScript")).toBe("ts")
  expect(normalizeLang("tsx")).toBe("ts")
  expect(normalizeLang("bash")).toBe("sh")
  expect(normalizeLang("brainfuck")).toBeUndefined()
  expect(langFromPath("src/app.test.tsx")).toBe("ts")
  expect(langFromPath("a/b/main.rs")).toBe("rust")
  expect(langFromPath("README")).toBeUndefined()
})

test("ts / js: keywords, strings, comments, numbers, functions, types", () => {
  const k = kinds("const x: Foo = parse('a', 42) // note", "ts")
  expect(k).toEqual(["const:keyword", "::operator", "Foo:type", "=:operator", "parse:function", "'a':string", "42:number", "// note:comment"])
  const tpl = "`x\n$" + "{y}`"
  expect(kinds(`/* a\nb */ let s = ${tpl}`, "js")).toEqual(["/* a\nb */:comment", "let:keyword", "=:operator", `${tpl}:string`])
})

test("python, shell, go, rust", () => {
  expect(kinds('def f(x):\n    return None  # done\n"""doc"""', "py")).toEqual([
    "def:keyword",
    "f:function",
    "::operator",
    "return:keyword",
    "None:number",
    "# done:comment",
    '"""doc""":string',
  ])
  expect(kinds('git commit -m "msg" $HOME # c', "sh")).toEqual(["git:function", "-m:operator", '"msg":string', "$HOME:type", "# c:comment"])
  expect(kinds("echo a#b", "sh")).toEqual(["echo:function"])
  expect(kinds("func main() { fmt.Println(1) }", "go")).toEqual(["func:keyword", "main:function", "Println:function", "1:number"])
  expect(kinds('fn main() { println!("hi"); }', "rust")).toEqual(["fn:keyword", "main:function", "println!:function", '"hi":string'])
})

test("json keys, css, html, markdown, diff, toml", () => {
  expect(kinds('{"a": 1, "b": [true, "x"]}', "json")).toEqual([
    '"a":function',
    "::operator",
    "1:number",
    '"b":function',
    "::operator",
    "true:number",
    '"x":string',
  ])
  expect(kinds(".btn { color: #fff; }", "css")).toEqual([".btn:type", "color:function", "#fff:number"])
  expect(kinds('<a href="x">hi</a><!-- c -->', "html")).toEqual(["a:keyword", "href:function", '"x":string', "a:keyword", "<!-- c -->:comment"])
  expect(kinds("# Title\n- item `code`", "md")).toEqual(["# Title:keyword", "-:operator", "`code`:string"])
  expect(kinds("@@ -1 +1 @@\n-old\n+new", "diff")).toEqual(["@@ -1 +1 @@:meta", "-old:removed", "+new:added"])
  expect(kinds('[ui]\ntheme = "x"', "toml")).toEqual(["[ui]:type", "theme:function", " =:operator", '"x":string'])
})

test("highlightCode: one segment list per line, theme colours, undefined for unknown languages", () => {
  const lines = highlightCode("const a = 1\n// hi", "ts", t)!
  expect(lines).toHaveLength(2)
  expect(lines[0]?.map((s) => s.text).join("")).toBe("const a = 1")
  expect(lines[0]?.[0]).toMatchObject({ text: "const", fg: c.keyword })
  expect(lines[1]?.[0]).toMatchObject({ text: "// hi", fg: c.comment, italic: true })
  expect(highlightCode("x", "cobol", t)).toBeUndefined()
  // theme syntax tokens win over the derived defaults
  expect(syntaxColors({ ...t, syntaxKeyword: "#123456" } as typeof t).keyword).toBe("#123456")
})

test("code fences: header with the language, gutter, highlighted rows, long lines wrap with ↩", () => {
  const rows = renderMarkdown("```ts\nconst a = 1\n```", 40, t)
  const text = rows.map((l) => l.segs.map((s) => s.text).join(""))
  expect(text[0]?.startsWith("┌ ts ─")).toBe(true)
  expect(text[1]).toBe("│ const a = 1")
  expect(rows[1]?.bg).toBe(t.backgroundElement)
  expect(rows[1]?.segs.find((s) => s.text === "const")?.fg).toBe(c.keyword)
  // syntax off: plain code colour
  const plain = renderMarkdown("```ts\nconst a = 1\n```", 40, t, { fg: t.text }, { syntax: false })
  expect(plain[1]?.segs.slice(1)).toEqual([{ text: "const a = 1", fg: t.toolArgs }])
  const long = codeBlock(["x".repeat(50)], "txt", 20, t).map((l) => l.segs.map((s) => s.text).join(""))
  expect(long.slice(1).every((r) => Bun.stringWidth(r) <= 20)).toBe(true)
  expect(long[1]?.endsWith("↩")).toBe(true)
  expect(long.slice(1).join("").replace(/[│↩ ]/g, "")).toBe("x".repeat(50))
})

test("tree-sitter captures map to non-overlapping tokens (later captures win)", () => {
  const toks = fromHighlights("let f = 1", [
    [0, 3, "keyword"],
    [4, 5, "variable"],
    [4, 5, "function"],
    [8, 9, "number"],
  ])
  expect(toks.filter((x) => x.kind !== "plain").map((x) => [x.start, x.end, x.kind])).toEqual([
    [0, 3, "keyword"],
    [4, 5, "function"],
    [8, 9, "number"],
  ])
})

test("tree-sitter refines ts highlighting asynchronously and bumps the version", async () => {
  let updates = 0
  const off = enableTreeSitter(() => updates++)
  const code = "type A = { x: number }\nconst f = (a: A) => a.x"
  const before = highlightVersion()
  highlightCode(code, "ts", t)
  const end = Date.now() + 20_000
  while (highlightVersion() === before && Date.now() < end) await Bun.sleep(25)
  off()
  expect(updates).toBeGreaterThan(0)
  const lines = highlightCode(code, "ts", t)!
  expect(lines[0]?.find((s) => s.text.includes("type"))?.fg).toBe(c.keyword)
  expect(lines.map((l) => l.map((s) => s.text).join(""))).toEqual(code.split("\n"))
}, 30_000)

test("a ts block still streaming (no closing fence) never starts a tree-sitter parse; once closed it does, once", () => {
  const off = enableTreeSitter()
  const before = highlightStats().tsRequests
  let src = "Here:\n```ts\n"
  for (let i = 0; i < 20; i++) {
    src += `const v${i} = ${i}\n`
    renderMarkdown(src, 60, t)
  }
  expect(highlightStats().tsRequests).toBe(before)
  renderMarkdown(`${src}\`\`\`\n`, 60, t)
  renderMarkdown(`${src}\`\`\`\n`, 60, t)
  expect(highlightStats().tsRequests).toBe(before + 1)
  off()
})

test("more code on show than the cache holds: each block is parsed once, a diff's lines never", async () => {
  const off = enableTreeSitter()
  const before = highlightStats().tsRequests
  const blocks = Array.from({ length: 700 }, (_, i) => `const block${i} = ${i}`)
  // three redraws of the same screen
  for (let k = 0; k < 3; k++) {
    for (const b of blocks) highlightCode(b, "ts", t)
    await Bun.sleep(100)
  }
  expect(highlightStats().tsRequests - before).toBe(700)
  highlightCode("const line = 1 // of a diff", "ts", t, {}, { refine: false })
  expect(highlightStats().tsRequests - before).toBe(700)
  off()
}, 30_000)

test("highlight caches are keyed by a hash and bounded in bytes", () => {
  const c = new BoundedCache<string>(10, 1000)
  for (let i = 0; i < 5; i++) c.set(`k${i}`, "v", 300)
  expect(c.size).toBe(3)
  expect(c.bytes).toBeLessThanOrEqual(1000)
  expect(c.get("k0")).toBeUndefined()
  expect(c.get("k4")).toBe("v")
  // many big blocks: memory stays capped, results stay right
  const first = highlightCode(`let a = "${"x".repeat(60_000)}"`, "py", t)
  for (let i = 0; i < 300; i++) highlightCode(`let a${i} = "${"y".repeat(60_000)}" # ${i}`, "py", t)
  expect(highlightStats().bytes).toBeLessThanOrEqual(8 * 1024 * 1024)
  // same length, different text: different results (the key isn't just the length)
  const x = highlightCode("x = 1 # a", "py", t)!
  const y = highlightCode("x = '1'#a", "py", t)!
  expect(x[0]?.map((s) => s.text).join("")).toBe("x = 1 # a")
  expect(y[0]?.map((s) => s.text).join("")).toBe("x = '1'#a")
  expect(first).toBeDefined()
})

test("markdown and diff keep their plain text (a README.md diff line is not blank)", () => {
  const text = (code: string, lang: string) => highlightCode(code, lang, t)?.map((l) => l.map((s) => s.text).join(""))
  expect(text("the fastest way", "md")).toEqual(["the fastest way"])
  expect(text("- see `a` and **b** here\nplain", "md")).toEqual(["- see `a` and **b** here", "plain"])
  expect(text(" context\n-old", "diff")).toEqual([" context", "-old"])
})
