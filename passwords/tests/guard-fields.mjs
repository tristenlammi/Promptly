// The check each box gets before a value goes in (guard.ts), in a real Chromium: what real
// sign-in pages do with their boxes is let through, and what would hide one is still refused.
//   cd e2e && node ../passwords/tests/guard-fields.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = createRequire(path.join(here, "../../e2e/package.json"))("@playwright/test");
const esbuild = await import(pathToFileURL(createRequire(path.join(here, "../../frontend/package.json")).resolve("esbuild")).href);
const built = await esbuild.build({
  stdin: { contents: `import * as g from "./guard"; window.__g = (el) => { const open = (e) => e.shadowRoot; const f = g.fieldIsFillable(el); return f.ok ? g.fieldIsClear(el, open) : f; }; window.__wakes = (el) => g.showsOnFocus(el, (e) => e.shadowRoot);`, resolveDir: path.join(here, "../../frontend/src/passwords/core/autofill"), loader: "ts" },
  bundle: true, format: "iife", write: false,
});

const box = '<input id="x" style="width:200px;height:30px">';
const at = "position:absolute;left:0;top:0;width:400px;height:200px;";
/** [what, html, let through?] The first group is what real sites do (Box, Stripe, ClickUp, design systems). */
const CASES = [
  ["plain", box, true],
  ["on frosted glass", `<div style="backdrop-filter:blur(8px)">${box}</div>`, true],
  ["an animation that ended on no blur", `<div style="filter:blur(0px);clip-path:inset(-8px)">${box}</div>`, true],
  ["slightly dimmed", `<div style="opacity:.85;filter:brightness(0.9)">${box}</div>`, true],
  ["a background picture before the form", `<div style="${at}pointer-events:none;background:#eee"></div><div style="position:relative">${box}</div>`, true],
  ["a background picture put underneath", `<div style="${at}pointer-events:none;background:#eee;z-index:-1"></div>${box}`, true],
  ["web components four deep", `<a-a></a-a><script>let d=4;class X extends HTMLElement{connectedCallback(){const r=this.attachShadow({mode:"open"});r.innerHTML=--d?'<div style="background:#fff"><a-a></a-a></div>':'${box}'}}customElements.define("a-a",X)</script>`, true],
  ["see-through", `<div style="opacity:.01">${box}</div>`, false],
  ["see-through a little at a time", `<div style="opacity:.6"><div style="opacity:.6">${box}</div></div>`, false],
  ["see-through by filter", `<div style="filter:opacity(0)">${box}</div>`, false],
  ["see-through itself", box.replace('style="', 'style="filter:opacity(0);'), false],
  ["blurred", `<div style="filter:blur(12px)">${box}</div>`, false],
  ["blacked out", `<div style="filter:brightness(0)">${box}</div>`, false],
  ["an svg filter", `<div style="filter:url(#f)">${box}</div>`, false],
  ["cut away", `<div style="clip-path:inset(50%)">${box}</div>`, false],
  ["cut to nothing by a circle", `<div style="clip-path:circle(0)">${box}</div>`, false],
  ["partly cut", `<div style="clip-path:inset(0 0 0 90%)">${box}</div>`, false],
  ["masked", `<div style="mask-image:linear-gradient(transparent,transparent)">${box}</div>`, false],
  ["shrunk", `<div style="transform:scale(0)">${box}</div>`, false],
  ["a cover that takes clicks", `${box}<div style="${at}background:#fff"></div>`, false],
  ["a cover that ignores clicks", `${box}<div style="${at}background:#fff;pointer-events:none"></div>`, false],
  ["a cover after a positioned form", `<div style="position:relative">${box}</div><div style="${at}background:#fff;pointer-events:none"></div>`, false],
  ["a cover lifted above a later form", `<div style="${at}background:#fff;pointer-events:none;z-index:5"></div><div style="position:relative">${box}</div>`, false],
  ["a cover lifted from inside a plain box", `<div style="position:absolute"><div style="${at}background:#fff;pointer-events:none;z-index:5"></div></div><div style="position:relative;z-index:1">${box}</div>`, false],
  ["a cover inside a web component's page", `<b-b></b-b><div style="${at}background:#fff;pointer-events:none"></div><script>customElements.define("b-b",class extends HTMLElement{connectedCallback(){this.attachShadow({mode:"open"}).innerHTML='${box}'}})</script>`, false],
];

/** [what, html, worth focusing to look again?] It still has to pass the check above afterwards. */
const label = (css) => `<div style="position:relative;width:200px;height:30px">${box}<span style="position:absolute;pointer-events:none;background:#fff;${css}">Email</span></div>`;
const WAKES = [
  ["see-through until used (Netflix)", box.replace('style="', 'style="filter:opacity(0);'), true],
  ["its own label on it (AliExpress)", label("left:0;top:0;width:200px;height:30px"), true],
  ["something bigger beside it", label("left:-50px;top:-50px;width:400px;height:200px"), false],
  ["a page's cover", `${box}<div style="${at}background:#fff"></div>`, false],
  ["see-through because of what's round it", `<div style="opacity:0">${box}</div>`, false],
];

const browser = await chromium.launch();
let bad = 0;
for (const [what, html, yes] of WAKES) {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><body style="margin:0">${html}</body>`);
  await page.addScriptTag({ content: built.outputFiles[0].text });
  const r = await page.evaluate(() => [window.__g(document.querySelector("#x")).ok, window.__wakes(document.querySelector("#x"))]);
  const right = r[0] === false && r[1] === yes;
  if (!right) bad++;
  console.log(`${right ? "ok  " : "FAIL"} refused as it is, ${yes ? "looked at again once focused" : "and not looked at again"}: ${what}`);
  await page.close();
}
for (const [what, html, ok] of CASES) {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><body style="margin:0">${html}</body>`);
  await page.addScriptTag({ content: built.outputFiles[0].text });
  const r = await page.evaluate(() => {
    const find = (root) => {
      for (const e of root.querySelectorAll("*")) {
        if (e.id === "x") return e;
        const inner = e.shadowRoot && find(e.shadowRoot);
        if (inner) return inner;
      }
      return null;
    };
    return window.__g(find(document));
  });
  if (r.ok !== ok) bad++;
  console.log(`${r.ok === ok ? "ok  " : "FAIL"} ${ok ? "let through" : "refused"}: ${what}${r.reason ? ` (${r.reason})` : ""}`);
  await page.close();
}
await browser.close();
console.log(bad ? `${bad} wrong` : `All ${CASES.length + WAKES.length} right`);
process.exitCode = bad ? 1 : 0;
