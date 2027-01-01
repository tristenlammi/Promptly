// Starts the pretend server and the pages, then the trial browser for one part, and checks what a
// site's own server would check of the passkeys.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { seed } from "./dist/seed.mjs";
import { startSites, startVault, TOKEN, USER } from "./server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const [app, out, ...parts] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const asked = [];
await startVault(8099, (l) => asked.push(l));
await startSites(8111, path.join(root, "passwords/test-sites/ext"));
const master = "correct horse battery staple 7!", site = "http://localhost:8111";
const secretKey = await seed("http://localhost:8099", TOKEN, master, site);
const challenge = Buffer.from("a-made-up-challenge-of-32-bytes!").toString("base64url");
const config = path.join(out, "config.json");
fs.writeFileSync(config, JSON.stringify({ site, dist: path.join(here, "dist"), challenge, agent: fs.readFileSync(path.join(root, "app/shell/src-tauri/src/web/agent.js"), "utf8"), vault: { serverUrl: "http://localhost:8099", token: TOKEN, userId: USER, secretKey, master } }));

let bad = 0;
for (const part of parts) {
  asked.length = 0;
  console.log(`\n==== ${part}`);
  const code = await new Promise((done) => {
    const p = spawn(path.join(app, "Contents/MacOS/trial"), [], { env: { ...process.env, TRIAL: config, TRIAL_PART: part, TRIAL_OUT: out }, stdio: ["ignore", "inherit", "inherit"] });
    const t = setTimeout(() => (console.log("took too long"), p.kill("SIGKILL")), 240_000);
    p.on("exit", (c, s) => (clearTimeout(t), done(c ?? s)));
  });
  if (code !== 0) (bad++, console.log(`FAIL  ${part} ended with ${code}`));
  if (part === "passwords") console.log("the vault server was asked:\n  " + [...new Set(asked)].join("\n  "));
}
fs.rmSync(config);

const { verifyRegistrationResponse, verifyAuthenticationResponse } = await import(createRequire(path.join(root, "e2e/package.json")).resolve("@simplewebauthn/server"));
for (const f of fs.readdirSync(out).filter((f) => /^passkey-.*\.json$/.test(f))) {
  const k = JSON.parse(fs.readFileSync(path.join(out, f)));
  const want = { expectedChallenge: challenge, expectedOrigin: k.origin, expectedRPID: k.rp, requireUserVerification: true };
  try {
    const m = await verifyRegistrationResponse({ response: k.made, ...want });
    const u = await verifyAuthenticationResponse({ response: k.used, ...want, credential: m.registrationInfo.credential });
    console.log(`${m.verified && u.verified ? "PASS" : "FAIL"}  ${f}: a site's server accepts the passkey, new and used`);
  } catch (e) {
    console.log(`FAIL  ${f}: ${e.message}`);
  }
}
process.exit(bad ? 1 : 0);
