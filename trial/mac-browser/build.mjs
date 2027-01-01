// The Passwords extension as it is (its test build, for Chromium), with one page of the trial's
// added, and the two helpers.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const esbuild = createRequire(path.join(root, "frontend/package.json"))("esbuild");
const out = path.join(here, "dist");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [path.join(root, "passwords/extension/build.mjs"), "chrome", "--test"], { stdio: "inherit" });
const ext = path.join(out, "passwords");
fs.cpSync(path.join(root, "passwords/extension/dist/chrome-test"), ext, { recursive: true });
const common = { bundle: true, target: "es2022", nodePaths: [path.join(root, "frontend/node_modules")], logLevel: "warning" };
await esbuild.build({ ...common, format: "iife", entryPoints: [path.join(here, "kit.ts")], outfile: path.join(ext, "trial.js") });
await esbuild.build({ ...common, format: "esm", platform: "node", entryPoints: [path.join(here, "seed.ts")], outfile: path.join(out, "seed.mjs") });
fs.writeFileSync(path.join(ext, "trial.html"), '<!doctype html><title>Trial</title><script src="trial.js"></script>');
