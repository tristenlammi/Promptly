// The extension as people download it. The desktop app's own build has every permission from the
// start, and must never end up here.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

const DIR = "public/downloads/";
const list = JSON.parse(readFileSync(`${DIR}PromptlyPasswordsExtension.json`, "utf8")) as Record<string, { file: string; size_bytes: number; sha256: string }> & { version: string };

describe.each(["chrome", "firefox"])("the %s download", (engine) => {
  const said = list[engine];
  const zip = readFileSync(DIR + said.file);
  const files = unzipSync(new Uint8Array(zip));
  const manifest = JSON.parse(strFromU8(files["manifest.json"])) as { version: string; host_permissions?: string[]; permissions: string[]; optional_host_permissions?: string[] };

  it("is the file the list describes", () => {
    expect(zip.length).toBe(said.size_bytes);
    expect(createHash("sha256").update(zip).digest("hex")).toBe(said.sha256);
    expect(manifest.version).toBe(list.version);
  });

  it("asks for sites and personal data only when someone turns it on", () => {
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.optional_host_permissions).toBeDefined();
    for (const p of ["tabs", "history", "bookmarks", "notifications", "clipboardRead"]) expect(manifest.permissions).not.toContain(p);
    expect(files["bridge.html"]).toBeUndefined();
    expect(files["test.html"]).toBeUndefined();
  });
});
