// node --test android/play-upload.test.mjs : against a Play of our own, nothing goes to Google.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { upload } from "./play-upload.mjs";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const file = join(mkdtempSync(join(tmpdir(), "play-")), "app.aab");
writeFileSync(file, Buffer.alloc(3_000_000, 7));

/** Runs it, and gives back what was asked of Play. */
async function played(options, fails = "", draft = {}) {
  const asked = [];
  const server = http.createServer((q, r) => {
    let size = 0;
    const parts = [];
    q.on("data", (d) => ((size += d.length), size < 9999 && parts.push(d)));
    q.on("end", () => {
      const what = `${q.method} ${q.url.replace("/androidpublisher/v3/applications/org.promptly.app", "")}`;
      asked.push({ what, size, body: Buffer.concat(parts).toString(), auth: q.headers.authorization });
      if (fails && what.includes(fails)) return r.writeHead(403).end(JSON.stringify({ error: { message: "Not allowed." } }));
      const answer = what.includes("/token") ? { access_token: "T" } : what === "POST /edits" ? { id: "7" } : what.includes("/bundles") ? { versionCode: 40 } : what === "GET /edits/7/tracks" ? { tracks: [{ track: "internal", releases: [{ status: "draft", ...draft }, { versionCodes: ["39"], status: "completed" }] }, { track: "production" }] } : {};
      r.end(JSON.stringify(answer));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const host = `http://127.0.0.1:${server.address().port}`;
  const said = [];
  try {
    const got = await upload({ key: { client_email: "a@b.example", private_key: privateKey }, host, tokens: `${host}/token`, say: (s) => said.push(s), ...options }).catch((e) => e);
    return { asked, said, got, what: asked.map((a) => a.what) };
  } finally {
    server.close();
  }
}

test("releases to the testers, and only to them", async () => {
  const r = await played({ file });
  assert.equal(r.got, 40);
  assert.deepEqual(r.what, ["POST /token", "POST /edits", "GET /edits/7/tracks", "POST /upload/edits/7/bundles?uploadType=media", "PUT /edits/7/tracks/internal", "POST /edits/7:validate", "POST /edits/7:commit"]);
  assert.equal(r.asked[3].size, 3_000_000);
  assert.deepEqual(JSON.parse(r.asked[4].body).releases, [{ versionCodes: ["40"], status: "completed" }]);
  assert.ok(r.asked.slice(1).every((a) => a.auth === "Bearer T"));
});

test("a try and a check release nothing", async () => {
  const tried = await played({ file, keep: false });
  assert.ok(!tried.what.some((w) => w.includes("commit")));
  assert.equal(tried.what.at(-1), "DELETE /edits/7");
  const looked = await played({});
  assert.deepEqual(looked.what, ["POST /token", "POST /edits", "GET /edits/7/tracks", "DELETE /edits/7"]);
  assert.match(looked.said[0], /39/);
});

test("a release somebody is preparing is left alone", async () => {
  const r = await played({ file }, "", { versionCodes: ["41"] });
  assert.match(r.got.message, /preparing/);
  assert.ok(!r.what.some((w) => /bundles|commit|PUT/.test(w)));
});

test("what Play refuses is said, and nothing is left behind", async () => {
  const r = await played({ file }, "bundles");
  assert.match(r.got.message, /403: Not allowed\./);
  assert.equal(r.what.at(-1), "DELETE /edits/7");
});
