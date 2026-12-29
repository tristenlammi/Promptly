#!/usr/bin/env node
// Writes Promptly's look, `design/tokens.json`, in the words of every part of it:
//   frontend/src/styles/tokens.css                 the web app (and the vault's page)
//   app/ui/src/styles/tokens.css                   the Windows app
//   android/.../look/Tokens.kt, res/values*/tokens.xml   the Android apps
//
//   node design/generate.mjs            write them
//   node design/generate.mjs --check    only say whether they are up to date (exit 1 when not)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SAYS = "Written by design/generate.mjs from design/tokens.json. Change it there, not here.";

const px = (v) => `${v}px`;

/** The CSS of one app. `modes` are the selectors for light and for dark. */
function css(t, app, modes) {
  const line = (name, value, note) => `  --${name}: ${value};${note ? ` /* ${note} */` : ""}`;
  const coloured = (at) => [...Object.entries(t.colour), ...Object.entries(t.shadow), ...Object.entries(app.own)].map(([n, v]) => line(n, v[at], at === 0 ? v[2] : ""));
  return `/* ${SAYS} */

:root {
${[
  ...Object.entries(app.plain ?? {}).map(([n, v]) => line(n, v)),
  ...Object.entries(t.radius).map(([n, [v, note]]) => line(n, px(v), note)),
  ...Object.entries(t.size).map(([n, [desk, , note]]) => line(n, px(desk), note)),
  ...Object.entries(t.motion).map(([n, [v, note]]) => line(n, `${v}ms`, note)),
  ...Object.entries(t.ease).map(([n, [v, note]]) => line(n, v, note)),
].join("\n")}
}

/* A phone, or anything else that is used with a finger. */
@media (max-width: 767px), (pointer: coarse) {
  :root {
${Object.entries(t.size).filter(([, [desk, phone]]) => desk !== phone).map(([n, [, phone]]) => `  ${line(n, px(phone))}`).join("\n")}
  }
}

${modes.light} {
  color-scheme: light;
${coloured(0).join("\n")}
}

${modes.dark} {
  color-scheme: dark;
${coloured(1).join("\n")}
}

/* The names these had before. They follow the ones above, also under a theme. */
${modes.both} {
${Object.entries(app.aliases).map(([n, to]) => line(n, `var(--${to})`)).join("\n")}
}
`;
}

/** "#D97757" or "rgba(…)" as 0xAARRGGBB. */
export function argb(v) {
  if (v.startsWith("#")) return `0xFF${v.slice(1).toUpperCase()}`;
  const [r, g, b, a] = v.match(/[\d.]+/g).map(Number);
  return `0x${[Math.round(a * 255), r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

const camel = (n) => n.replace(/-(\w)/g, (_, c) => c.toUpperCase());

function kotlin(t) {
  const colours = Object.entries(t.colour);
  const mode = (at) => colours.map(([n, v]) => `        ${camel(n)} = Color(${argb(v[at])}),`).join("\n");
  const numbers = (group, at, unit) => Object.entries(group).map(([n, v]) => `    ${v.at(-1) ? `/** ${v.at(-1)}. */\n    ` : ""}val ${camel(n)} = ${v[at]}.${unit}`).join("\n");
  return `// ${SAYS}
package org.promptly.sync.look

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Every colour of Promptly's look, once for light and once for dark. */
@Immutable
class Colours(
${colours.map(([n, v]) => `    ${v[2] ? `/** ${v[2]}. */\n    ` : ""}val ${camel(n)}: Color,`).join("\n")}
)

object Tokens {
    val light = Colours(
${mode(0)}
    )
    val dark = Colours(
${mode(1)}
    )

    /** The accent, for what draws without Compose: notifications, bitmaps. */
    const val ACCENT = ${argb(t.colour.accent[0])}.toInt()

${numbers(t.radius, 0, "dp")}

${numbers(Object.fromEntries(Object.entries(t.size).filter(([n]) => n.startsWith("h-"))), 1, "dp")}

${numbers(Object.fromEntries(Object.entries(t.size).filter(([n]) => n.startsWith("t-"))), 1, "sp")}

    /** Milliseconds. */
${Object.entries(t.motion).map(([n, [v]]) => `    const val ${n.toUpperCase().replace("-", "_")} = ${v}`).join("\n")}
}
`;
}

/** The colours a window needs before anything is drawn in it. */
function xml(t, at) {
  const names = ["ground", "sheet", "card", "text", "accent"];
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- ${SAYS} -->
<resources>
${names.map((n) => `    <color name="look_${n}">${t.colour[n][at]}</color>`).join("\n")}
</resources>
`;
}

/** Every file, by its path from the root of the repository. */
export function files(t) {
  const android = "android/app/src/main";
  return {
    "frontend/src/styles/tokens.css": css(t, t.web, { light: ":root", dark: "html.dark", both: ":root" }),
    // A part of the page may be of the other mode (the pictures of the looks), so the old names are said again there.
    "app/ui/src/styles/tokens.css": css(t, t.windows, { light: ':root,\n[data-theme="light"]', dark: '[data-theme="dark"]', both: ':root,\n[data-theme="light"],\n[data-theme="dark"]' }),
    [`${android}/java/org/promptly/sync/look/Tokens.kt`]: kotlin(t),
    [`${android}/res/values/tokens.xml`]: xml(t, 0),
    [`${android}/res/values-night/tokens.xml`]: xml(t, 1),
  };
}

/** What is wrong with the tokens themselves. */
export function wrong(t) {
  const out = [];
  const known = new Set([...Object.keys(t.colour), ...Object.keys(t.shadow), ...Object.keys(t.motion)]);
  for (const app of ["web", "windows"]) {
    for (const [n, to] of Object.entries(t[app].aliases)) {
      if (!known.has(to)) out.push(`${app}: --${n} points at --${to}, which is not there`);
      if (known.has(n)) out.push(`${app}: --${n} is an old name and a new one`);
    }
  }
  for (const [n, [l, d]] of Object.entries(t.colour)) for (const v of [l, d]) if (!/^(#[0-9A-F]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/.test(v)) out.push(`${n}: "${v}" is not "#RRGGBB" or "rgba(r, g, b, a)"`);
  return out;
}

export const read = () => JSON.parse(fs.readFileSync(path.join(ROOT, "design/tokens.json"), "utf8"));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const t = read();
  const check = process.argv.includes("--check");
  const problems = wrong(t);
  for (const [name, text] of problems.length ? [] : Object.entries(files(t))) {
    const at = path.join(ROOT, name);
    const there = fs.existsSync(at) ? fs.readFileSync(at, "utf8").replace(/\r\n/g, "\n") : null;
    if (there === text) continue;
    if (check) problems.push(`${name} is not what design/tokens.json says: run node design/generate.mjs`);
    else {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
      console.log(`wrote ${name}`);
    }
  }
  for (const p of problems) console.error(p);
  process.exit(problems.length ? 1 : 0);
}
