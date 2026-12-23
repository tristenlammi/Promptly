// Puts the font, the icons and the app's own colours into one file: node docs/mocks/browser/build.mjs
import fs from "node:fs"; import path from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)); const ui = path.resolve(here, "../../../app/ui");
let html = fs.readFileSync(path.join(here, "template.html"), "utf8");
// Every quoted word that is the name of an icon.
const has = (n) => ["", "-pattern"].some((x) => fs.existsSync(path.join(ui, "node_modules/lucide-react/dist/esm/icons", n + x + ".mjs")));
const names = [...new Set([...html.slice(html.indexOf("<script>")).matchAll(/"([a-z][a-z0-9-]*)"/g)].map((m) => m[1]))].filter(has);
const icons = {};
for (const n of names) {
  const dir = path.join(ui, "node_modules/lucide-react/dist/esm/icons");
  let f = path.join(dir, n + ".mjs");
  if (!fs.existsSync(f)) { f = path.join(dir, n + "-pattern.mjs"); }
  if (!fs.existsSync(f)) { console.log("no icon", n); continue; }
  let mod = await import(pathToFileURL(f).href);
  // An old name only points at the new one.
  if (!mod.__iconData) mod = await import(pathToFileURL(path.join(dir, fs.readFileSync(f, "utf8").match(/from '\.\/([a-z0-9-]+\.mjs)'/)[1])).href);
  const { __iconData } = mod;
  icons[n] = __iconData.node.map(([t, a]) => `<${t} ${Object.entries(a).filter(([k]) => k !== "key").map(([k, v]) => `${k}="${v}"`).join(" ")}/>`).join("");
}
const face = (w) => `@font-face { font-family: "DM Sans"; src: url(data:font/woff2;base64,${fs.readFileSync(path.join(ui, `node_modules/@fontsource/dm-sans/files/dm-sans-latin-${w}-normal.woff2`)).toString("base64")}) format("woff2"); font-weight: ${w}; }`;
html = html.replace("/*TOKENS*/", () => fs.readFileSync(path.join(ui, "src/styles/tokens.css"), "utf8")).replace("/*ICONS*/{}", () => JSON.stringify(icons)).replace(/@font-face \{ font-family: "DM Sans"; src: url\(data:font\/woff2;base64,FONT\)[^}]*\}/, () => [400, 500, 600, 700].map(face).join("\n"));
fs.writeFileSync(path.join(here, "browser-mock.html"), html);
console.log("built", names.length, "icons", Math.round(html.length / 1024) + " KB");
