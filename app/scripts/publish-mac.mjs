// Puts Promptly for Mac where a Promptly server hands it out: `frontend/public/downloads`, with
// the version file that the Install apps page reads. There is no Mac here to build it on, so it
// is the one GitHub's Mac built and tested ("Mac app", .github/workflows/mac.yml).
//
//   node app/scripts/publish-mac.mjs
//
// It takes the newest run that passed on exactly this code of the app, and nothing else. Needs `gh`, signed in. The app doesn't update itself on a Mac, so there is no signature.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const out = join(root, "frontend/public/downloads");
const ask = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// This script itself is in app/, as is the README: what has to be the same is what gets built.
// The vault's extension is part of the app, and is made of the other two.
const PARTS = ["app/crates", "app/shell", "app/ui", "app/Cargo.toml", "app/Cargo.lock", "passwords", "frontend/src/passwords", ":(exclude,glob)**/*.md"];
if (ask("git", "status", "--porcelain", "--", ...PARTS)) throw new Error("The app has changes that aren't committed, so no build is of this code.");
const same = (commit) => {
  try {
    return ask("git", "diff", "--name-only", commit, "HEAD", "--", ...PARTS) === "";
  } catch {
    return false; // a commit that isn't here
  }
};

const runs = JSON.parse(ask("gh", "run", "list", "--workflow", "Mac app", "--status", "success", "-L", "30", "--json", "databaseId,headSha,url"));
const run = runs.find((r) => same(r.headSha));
if (!run) throw new Error('No "Mac app" run has passed on this code. Push it (or start the workflow by hand) and wait for it.');

const dir = mkdtempSync(join(tmpdir(), "promptly-mac-"));
try {
  execFileSync("gh", ["run", "download", String(run.databaseId), "-n", "mac-app", "-D", dir], { cwd: root, stdio: "inherit" });
  const dmgs = readdirSync(dir).filter((f) => f.endsWith(".dmg"));
  const version = /^\[workspace\.package\][^[]*?^version = "([^"]+)"/ms.exec(readFileSync(join(root, "app/Cargo.toml"), "utf8"))?.[1];
  if (dmgs.length !== 1 || !dmgs[0].includes(`_${version}_`)) throw new Error(`Expected one .dmg of ${version}, got: ${dmgs.join(", ") || "none"}`);
  const bytes = readFileSync(join(dir, dmgs[0]));
  // A disk image ends with a block that starts with "koly".
  if (bytes.toString("latin1", bytes.length - 512, bytes.length - 508) !== "koly") throw new Error(`${dmgs[0]} isn't a whole disk image`);
  writeFileSync(join(out, "Promptly.dmg"), bytes);
  const info = { version, file: "Promptly.dmg", size_bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  writeFileSync(join(out, "PromptlyMac.json"), JSON.stringify(info, null, 2) + "\n");
  console.log(`Promptly for Mac ${version} is in ${out} (${(bytes.length / 1048576).toFixed(1)} MB), built and tested in ${run.url}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
