// Puts Promptly for Android on the GitHub release that frontend/public/downloads/Promptly.json
// names, and checks that what comes back is that file. Servers send phones there.
//
//   node scripts/publish-android.mjs           after the release is tagged, before main is pushed
//   node scripts/publish-android.mjs --check   is it there, and the right one? Changes nothing
//
// Needs `gh`, signed in. The release is made for the tag, so the tag is pushed first.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const about = JSON.parse(fs.readFileSync("frontend/public/downloads/Promptly.json", "utf8"));
const [, repo, tag] = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/(v[\d.]+)\/Promptly\.apk$/.exec(about.url) ?? [];
if (!tag) throw new Error("Promptly.json has no address on GitHub");

/** The file as a phone gets it: no sign-in. */
async function there() {
  const r = await fetch(about.url);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const hash = createHash("sha256");
  for await (const part of r.body) hash.update(part);
  return hash.digest("hex");
}
const has = (...args) => {
  try {
    execFileSync("gh", args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

let got = await there();
if (got === null && !process.argv.includes("--check")) {
  const apk = "android/dist/Promptly.apk";
  if (createHash("sha256").update(fs.readFileSync(apk)).digest("hex") !== about.sha256) throw new Error(`${apk} isn't the file Promptly.json describes`);
  if (!has("api", `repos/${repo}/git/ref/tags/${tag}`)) throw new Error(`${tag} isn't on GitHub yet: git push origin ${tag}`);
  if (!has("release", "view", tag, "-R", repo)) {
    const notes = fs.readFileSync("CHANGELOG.md", "utf8").replace(/\r/g, "").split(/^## /m).find((s) => s.startsWith(`[${tag.slice(1)}]`));
    execFileSync("gh", ["release", "create", tag, "-R", repo, "--verify-tag", "--title", `Promptly ${tag}`, "--notes-file", "-"], { input: notes?.split("\n").slice(1).join("\n").trim() ?? "", stdio: ["pipe", "inherit", "inherit"] });
  }
  execFileSync("gh", ["release", "upload", tag, apk, "-R", repo], { stdio: "inherit" });
  // GitHub goes on saying "not found" for a minute or two to whoever asked before it was there.
  for (let i = 0; i < 30 && (got = await there()) === null; i++) await new Promise((r) => setTimeout(r, 6000));
}
if (got !== about.sha256) {
  console.error(got === null ? `Not there: ${about.url}` : "What is on GitHub isn't the file Promptly.json describes");
  process.exit(1);
}
console.log(`Promptly for Android ${about.version} is at ${about.url}, and it is the right file.`);
