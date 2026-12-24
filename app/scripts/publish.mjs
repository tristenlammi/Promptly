// Puts the built installer where a Promptly server hands it out: `frontend/public/downloads` of
// the Promptly source, with the version file that Promptly's Install apps page and the app's own
// updates read. `release.ps1` runs this after the build. Both files keep the name the app had
// before it was one with Promptly: the copies people have look for a new version there.
//
//   node scripts/publish.mjs [--to <folder>]
//
// It is signed with the owner's key when there is one (`make-update-key.ps1`), which asks for
// the key's password. Without a signature people can still install it by hand, but the app will
// not update itself to it.

import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dirname, "..");
const at = process.argv.indexOf("--to");
const out = resolve(at > 0 ? process.argv[at + 1] : join(app, "../frontend/public/downloads"));
if (!existsSync(out)) throw new Error(`There is no folder ${out}. Name one with --to.`);

const version = /^\[workspace\.package\][^[]*?^version = "([^"]+)"/ms.exec(readFileSync(join(app, "Cargo.toml"), "utf8"))?.[1];
const installer = join(app, "target/release/bundle/nsis", `Promptly_${version}_x64-setup.exe`);
if (!existsSync(installer)) throw new Error(`Build it first (scripts/build-installer.ps1): there is no ${installer}`);
const bytes = readFileSync(installer);

const signature = sign();
copyFileSync(installer, join(out, "PromptlyProjects-Setup.exe"));
const info = { version, file: "PromptlyProjects-Setup.exe", size_bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), ...(signature ? { signature } : {}) };
writeFileSync(join(out, "PromptlyProjects.json"), JSON.stringify(info, null, 2) + "\n");
console.log(`Promptly for Windows ${version} is in ${out} (${(bytes.length / 1048576).toFixed(1)} MB, ${signature ? "signed" : "NOT signed: the app will not update itself to it"}).`);

function sign() {
  const key = process.env.PP_UPDATE_PRIVATE_KEY && resolve(process.env.PP_UPDATE_PRIVATE_KEY) || join(homedir(), ".tauri", "promptly-projects.key");
  const pub = readFileSync(join(app, "shell/src-tauri/update-key.pub"), "utf8").trim();
  if (!existsSync(key) || !pub) return null;
  const sig = `${installer}.sig`;
  rmSync(sig, { force: true });
  // The version goes into the signature: a server cannot pass an old release off as a new one.
  execFileSync("cargo", ["tauri", "signer", "sign", "-f", key, "--app-version", version, installer], { stdio: "inherit", cwd: join(app, "shell/src-tauri") });
  const text = readFileSync(sig, "utf8").trim();
  if (!fits(pub, text)) throw new Error("The signature does not fit update-key.pub, so no installed app would take this version. Nothing was published.");
  return text;
}

/** Does the signature fit the key that is built into the app? (minisign's own format.) */
function fits(pub, text) {
  const line = (t, n) => Buffer.from(t, "base64").toString("utf8").split("\n")[n].trim();
  const key = Buffer.from(line(pub, 1), "base64");
  const made = Buffer.from(line(text, 1), "base64");
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), key.subarray(10)]);
  return made.subarray(2, 10).equals(key.subarray(2, 10)) && verify(null, createHash("blake2b512").update(bytes).digest(), createPublicKey({ key: der, format: "der", type: "spki" }), made.subarray(10));
}
