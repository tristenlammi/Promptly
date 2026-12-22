// Signs a file the way `cargo tauri signer sign --app-version` does (a prehashed minisign
// signature wrapped in base64), with the key printed in RFC 8032 (section 7.1, test 1). Everyone
// has that key: it is for tests, and no app that people get accepts it.
//
//   node lib/test-sign.mjs <file> [version]     prints the key and the signature

import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SEED = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
const PUBLIC = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
const ID = Buffer.from("PPTESTID");
const secret = createPrivateKey({ key: Buffer.from(`302e020100300506032b657004220420${SEED}`, "hex"), format: "der", type: "pkcs8" });
const b64 = (...parts) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p))).toString("base64");

export const testKey = b64(`untrusted comment: test key\n${b64("Ed", ID, Buffer.from(PUBLIC, "hex"))}\n`);

export function testSign(bytes, version, file = "setup.exe") {
  const comment = `timestamp:1766361600\tfile:${file}${version ? `\tversion:${version}` : ""}`;
  const signature = sign(null, createHash("blake2b512").update(bytes).digest(), secret);
  const over = sign(null, Buffer.concat([signature, Buffer.from(comment)]), secret);
  return b64(`untrusted comment: test signature\n${b64("ED", ID, signature)}\ntrusted comment: ${comment}\n${b64(over)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  console.log(testKey);
  console.log(testSign(readFileSync(process.argv[2]), process.argv[3]));
}
