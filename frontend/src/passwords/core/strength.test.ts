import { expect, it } from "vitest";

import { strongEnough } from "./strength";

it("takes random words as a vault password, and nothing that is easy to guess", async () => {
  expect(await strongEnough("correct horse battery staple 7!")).toBe(true);
  expect(await strongEnough("velvet otter kettle mountain")).toBe(true);
  expect(await strongEnough("password1234")).toBe(false);
  expect(await strongEnough("summer2026")).toBe(false);
});

// A client without the check takes no password at all, and says that it's too easy to guess.
it("has every screen where a vault is made or joined pass it on", () => {
  const files = import.meta.glob(["../../../../passwords/extension/src/vault.tsx", "../../../../passwords/desktop/src/main.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;
  expect(Object.keys(files)).toHaveLength(2);
  for (const text of Object.values(files)) {
    const made = text.split(/new VaultClient\(/).slice(1).filter((part) => /return <(Onboarding|JoinDevice)/.test(part.slice(0, 400)));
    expect(made.length).toBeGreaterThan(0);
    for (const part of made) expect(part.slice(0, 400)).toContain("strongEnough");
  }
});
