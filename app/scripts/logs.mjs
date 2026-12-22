#!/usr/bin/env node
// What went wrong in the last runs of the app.
//
//   node scripts/logs.mjs            the last 5 runs: how each ended, its warnings and errors
//   node scripts/logs.mjs 12         the last 12
//   node scripts/logs.mjs --all      every line of the newest run
//
// Reads app/.logs (the app as started by scripts/run.ps1) and the data folder's own logs (an
// installed app). Reads only. See "Logs" in shell/README.md.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".logs");
const base =
  process.platform === "win32"
    ? process.env.LOCALAPPDATA
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"));
const folders = [...new Set([process.env.PP_LOG_DIR, here, base && join(base, "PromptlyProjects", "shell", "logs")])].filter((d) => d && existsSync(d));

/** Whether the process a file is named after still runs. */
function running(pid) {
  try {
    process.kill(pid, 0); // Asks; sends nothing.
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

// A long run has several files: `run-….log`, `run-….2.log`.
const runs = new Map();
for (const dir of folders)
  for (const name of readdirSync(dir)) {
    const m = /^(run-\d{8}-\d{6}-(\d+))(?:\.(\d+))?\.log$/.exec(name);
    if (!m) continue;
    const run = runs.get(m[1]) ?? { dir, name: m[1], pid: Number(m[2]), parts: [] };
    run.parts.push({ n: Number(m[3] ?? 1), path: join(dir, name) });
    runs.set(m[1], run);
  }
const newest = [...runs.values()].sort((a, b) => (a.name < b.name ? 1 : -1));
const read = (run) =>
  run.parts
    .sort((a, b) => a.n - b.n)
    .map((p) => readFileSync(p.path, "utf8"))
    .join("");

const build = join(here, "build.log");
if (existsSync(build)) {
  const text = readFileSync(build, "utf8");
  const code = /\(ended with code (\d+)\)\s*$/.exec(text)?.[1];
  console.log(`Last build, ${statSync(build).mtime.toLocaleString()}: ${code === "0" ? "fine" : `FAILED (${code ? `code ${code}` : "cut off"})\n${text.trimEnd().split("\n").slice(-25).join("\n")}`}`);
}
if (!newest.length) console.log(`No runs yet. Looked in:\n  ${folders.join("\n  ") || here}`);

if (process.argv.includes("--all")) {
  if (newest[0]) console.log(`${newest[0].dir}\n${read(newest[0])}`);
  process.exit(0);
}

for (const run of newest.slice(0, Number(process.argv[2]) || 5)) {
  // A line that does not begin with a time goes on from the one before (a backtrace).
  const entries = read(run).split(/\n(?=\d{4}-\d\d-\d\dT)/);
  const ended = entries.slice(-3).some((l) => l.includes("the app ended"));
  const last = entries.at(-1)?.slice(0, 19);
  console.log(`\n${run.name}  ${ended ? "ended as it should" : running(run.pid) ? "still open" : "CRASHED OR KILLED"}  (last line ${last}Z)\n  ${run.dir}`);
  const seen = new Map();
  for (const l of entries) {
    const m = /^(\S+)\s+(WARN|ERROR)\s+([\s\S]*)$/.exec(l.trimEnd());
    if (!m) continue;
    const key = `${m[2]} ${m[3]}`;
    const known = seen.get(key);
    if (known) known.n++;
    else seen.set(key, { at: m[1].slice(11, 19), n: 1 });
  }
  if (!seen.size) console.log("  nothing went wrong");
  for (const [what, { at, n }] of seen) console.log(`  ${at} ${what.replaceAll("\n", "\n    ")}${n > 1 ? `  (${n} times)` : ""}`);
  if (!ended && !running(run.pid)) console.log(`  The last lines before it stopped:\n    ${entries.slice(-8).join("\n").trimEnd().replaceAll("\n", "\n    ")}`);
}
