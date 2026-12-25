// Puts a built Play bundle on Google Play's internal testing track, so nobody has to do it by hand
// in Play Console. It can't publish to everyone: only the testing track is ever named here, and
// the account it uses should have no more than "Release apps to testing tracks".
//
//   node android/play-upload.mjs --check            is the key good? Changes nothing
//   node android/play-upload.mjs <file.aab> --try   uploads, asks Play if it would do, keeps nothing
//   node android/play-upload.mjs <file.aab>         uploads and releases to the testers
//
// The key is a Google service account's, kept OUTSIDE the repo beside the app's signing key:
// %USERPROFILE%\.promptly\play-upload.json. Never print it or copy it in here.
import { createSign } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const APP = "org.promptly.app";
/** Internal testing. Google's own page calls it "qa", but the app's list of tracks says this. */
const TRACK = "internal";
const HOST = "https://androidpublisher.googleapis.com";
const TOKENS = "https://oauth2.googleapis.com/token";

async function ask(url, init = {}, minutes = 2) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(minutes * 60_000) });
  const text = await r.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    // Not from the API itself: the status says enough.
  }
  if (!r.ok) throw new Error(`Google said ${r.status}: ${body.error?.message ?? body.error_description ?? body.error ?? "no reason given"}`);
  return body;
}

/** A pass for an hour, for what the service account may do on Play and nothing else. */
async function pass(key, tokens) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const text = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iss: key.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: TOKENS, iat: now, exp: now + 3600 })}`;
  const assertion = `${text}.${createSign("RSA-SHA256").update(text).sign(key.private_key, "base64url")}`;
  const r = await ask(tokens, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) });
  return r.access_token;
}

/** `file`: none, only looks. `keep`: false throws the upload away once Play has looked at it. */
export async function upload({ key, file, keep = true, host = HOST, tokens = TOKENS, say = console.log }) {
  const auth = { authorization: `Bearer ${await pass(key, tokens)}` };
  const at = `/androidpublisher/v3/applications/${APP}/edits`;
  const json = (method, path, body) => ask(`${host}${at}${path}`, { method, headers: { ...auth, ...(body ? { "content-type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  const { id } = await json("POST", "");
  let done = false;
  try {
    const { tracks = [] } = await json("GET", `/${id}/tracks`);
    const releases = tracks.find((t) => t.track === TRACK)?.releases ?? [];
    const now = releases.filter((r) => r.status !== "draft").flatMap((r) => r.versionCodes ?? []).map(Number);
    say(`The testers have ${now.length ? `version code ${Math.max(...now)}` : "nothing yet"}.`);
    if (!file) return null;
    // What is released takes the place of all that is on the track.
    if (releases.some((r) => r.status === "draft" && (r.versionCodes?.length || r.releaseNotes?.length))) throw new Error("Somebody is preparing a release in Play Console. Finish or discard that one first.");
    say(`Uploading ${(statSync(file).size / 1e6).toFixed(0)} MB…`);
    const { versionCode } = await ask(`${host}/upload${at}/${id}/bundles?uploadType=media`, { method: "POST", headers: { ...auth, "content-type": "application/octet-stream" }, body: readFileSync(file) }, 20);
    await json("PUT", `/${id}/tracks/${TRACK}`, { track: TRACK, releases: [{ versionCodes: [String(versionCode)], status: "completed" }] });
    await json("POST", `/${id}:validate`);
    if (keep) {
      await json("POST", `/${id}:commit`);
      done = true;
    }
    say(keep ? `Version code ${versionCode} is released to the testers.` : `Play would take version code ${versionCode}. Nothing was released.`);
    return versionCode;
  } finally {
    // One that isn't committed changes nothing; it only shouldn't lie about.
    if (!done) await json("DELETE", `/${id}`).catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--"));
  const place = join(homedir(), ".promptly", "play-upload.json");
  try {
    if (!file && !args.includes("--check")) throw new Error("Name the .aab file, or use --check.");
    let key;
    try {
      key = JSON.parse(readFileSync(place, "utf8"));
    } catch {
      throw new Error(`There is no usable key at ${place}.`);
    }
    await upload({ key, file: args.includes("--check") ? undefined : file, keep: !args.includes("--try") });
    if (args.includes("--check")) console.log("The key works.");
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
