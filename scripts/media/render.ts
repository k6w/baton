/**
 * Turns frames captured by `scripts/media/capture.tsx` into one self-contained HTML page: a terminal
 * window drawn with the site's monospace font, cell for cell from the captured spans and colors.
 * `window.show(i)` paints frame i; `window.frames` lists `{ t, name }`. Screenshot it with any
 * headless browser (scripts/media/README.md).
 *
 *   bun scripts/media/render.ts <frames.jsonl> <out.html> [title]
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const [src, out, title = "baton"] = process.argv.slice(2)
if (!src || !out) {
  console.error("usage: bun scripts/media/render.ts <frames.jsonl> <out.html> [title]")
  process.exit(2)
}
const frames = readFileSync(src, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
const fonts = pathToFileURL(resolve(join(import.meta.dir, "..", "..", "docs", "assets", "fonts"))).href

const html = `<!doctype html><meta charset="utf-8"><title>${title}</title>
<style>
@font-face { font-family: Mono; src: url(${fonts}/jetbrains-mono.woff2) format("woff2"); font-weight: 100 900; }
@font-face { font-family: MonoSym; src: url(${fonts}/jetbrains-mono-symbols.woff2) format("woff2"); }
html, body { margin: 0; background: transparent; }
#win { display: inline-block; margin: 0; background: #131519; border-radius: 10px; overflow: hidden;
  box-shadow: 0 0 0 1px #2c3039; }
#bar { height: 34px; display: flex; align-items: center; padding: 0 14px; gap: 10px; background: #0e1013;
  font: 500 13px/1 "Segoe UI", system-ui, sans-serif; color: #8a92a8; }
#bar b { color: #dde2ee; font-weight: 600; }
#bar .dot { width: 9px; height: 9px; border-radius: 50%; background: #e0875c; }
#term { padding: 12px 14px 14px; font-family: Mono, MonoSym, "Cascadia Mono", Consolas, "Segoe UI Symbol", monospace;
  font-size: 15px; font-variant-ligatures: none; color: #dde2ee; }
.l { height: 20px; line-height: 20px; white-space: pre; display: flex; }
.l span { display: inline-block; overflow: hidden; flex: none; }
.l span[data-g] { overflow: visible; text-align: center; font-size: 13px; }
.b { font-weight: 700; } .d { opacity: .62; } .i { font-style: italic; } .u { text-decoration: underline; } .s { text-decoration: line-through; }
</style>
<div id="win"><div id="bar"><span class="dot"></span><b>${title}</b><span>~/my-app</span></div><div id="term"></div></div>
<script>
const FRAMES = ${JSON.stringify(frames)};
window.frames = FRAMES.map((f, i) => ({ i, t: f.t, name: f.name }));
let CW = 9;
const measure = () => { const s = document.createElement("span"); s.style.cssText = "font:15px Mono;position:absolute;visibility:hidden;white-space:pre"; s.textContent = "M".repeat(100); document.body.appendChild(s); const w = s.getBoundingClientRect().width / 100; s.remove(); return w };
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
window.show = (i) => {
  const f = FRAMES[i];
  let h = "";
  for (const line of f.lines) {
    h += '<div class="l">';
    for (const [text, fg, bg, attr, width] of line) {
      const inv = attr & 32;
      const c = inv ? bg || "#161a24" : fg;
      const b = inv ? fg : bg;
      const cls = [attr & 1 ? "b" : "", attr & 2 ? "d" : "", attr & 4 ? "i" : "", attr & 8 ? "u" : "", attr & 128 ? "s" : ""].filter(Boolean).join(" ");
      const open = (w) => '<span' + (cls ? ' class="' + cls + '"' : "") + ' style="width:' + (w * CW).toFixed(3) + 'px;' + (c ? "color:" + c + ";" : "") + (b ? "background:" + b : "") + '">';
      const chars = [...text];
      // a glyph from a fallback font can be wider than a cell: give each non-ASCII one its own cell
      if (chars.length !== width || !/[^\\x20-\\x7e]/.test(text)) {
        h += open(width) + esc(text) + "</span>";
        continue;
      }
      let run = "";
      for (const ch of chars) {
        // full and half blocks are painted, not typeset: a font's block glyphs leave seams between rows
        if (ch === "█" || ch === "▀" || ch === "▄") {
          if (run) h += open(run.length) + esc(run) + "</span>";
          run = "";
          const under = b || "transparent";
          const ink = c || "#e7e4dd";
          const fill = ch === "█" ? ink : ch === "▀" ? "linear-gradient(" + ink + " 50%, " + under + " 50%)" : "linear-gradient(" + under + " 50%, " + ink + " 50%)";
          h += '<span style="width:' + CW.toFixed(3) + "px;height:20px;background:" + fill + '"></span>';
          continue;
        }
        if (ch.charCodeAt(0) < 0x7f || /[\\u2500-\\u259f]/.test(ch)) { run += ch; continue }
        if (run) h += open(run.length) + esc(run) + "</span>";
        run = "";
        h += open(1).replace("<span", '<span data-g="1"') + esc(ch) + "</span>";
      }
      if (run) h += open(run.length) + esc(run) + "</span>";
    }
    h += "</div>";
  }
  document.getElementById("term").innerHTML = h;
  document.getElementById("term").style.width = (f.cols * CW).toFixed(1) + "px";
};
document.fonts.load("15px Mono").then(() => document.fonts.ready).then(() => { CW = measure(); show(0); document.body.dataset.ready = "1" });
</script>`
writeFileSync(out, html)
console.log(`${out}: ${frames.length} frames (${frames.filter((f) => f.name).length} stills)`)
