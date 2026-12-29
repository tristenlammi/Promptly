// Makes the word list the Android app judges vault passwords with, from the same dictionaries
// the web vault uses (zxcvbn-ts, MIT). Each line is a word and its best rank, in byte order, so
// the phone can search it without unpacking it into memory.
//   node passwords/word-ranks.mjs
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const from = createRequire(new URL("../frontend/package.json", import.meta.url));
const common = from("@zxcvbn-ts/language-common");
const en = from("@zxcvbn-ts/language-en");

const best = new Map();
for (const list of Object.values({ ...common.dictionary, ...en.dictionary })) {
  list.forEach((word, i) => {
    const w = String(word).toLowerCase();
    if (w.length < 3 || /[\t\n\r]/.test(w)) return;
    if (!(best.get(w) <= i + 1)) best.set(w, i + 1);
  });
}
const lines = [...best].map(([w, r]) => [Buffer.from(w, "utf8"), r]).sort((a, b) => Buffer.compare(a[0], b[0]));
const out = fileURLToPath(new URL("../android/app/src/main/assets/passwords/word-ranks.txt", import.meta.url));
writeFileSync(out, lines.map(([w, r]) => `${w.toString("utf8")}\t${r}\n`).join(""));
console.log(`${lines.length} words`);
