import { afterEach, describe, expect, it, vi } from "vitest";

import { fromPhone, phonePicker, pickedToContact } from "./phonePicker";

afterEach(() => vi.unstubAllGlobals());

describe("people picked on the phone", () => {
  it("become names, numbers and an address, the same number once", () => {
    expect(pickedToContact({ name: ["Nina Park"], tel: ["0412 555 777", "0412555777"], email: ["nina@example.com"], address: [{ addressLine: ["14 Wattle St"], city: "Unley" }] })).toMatchObject({
      first: "Nina",
      last: "Park",
      phones: [{ value: "0412 555 777" }],
      emails: [{ value: "nina@example.com" }],
      addresses: [{ street: "14 Wattle St", city: "Unley" }],
    });
    expect(pickedToContact({ name: [""], tel: [], email: [] })).toBeNull();
  });

  it("asks only for what this phone can give, several at once", async () => {
    const select = vi.fn().mockResolvedValue([{ name: ["Tom"], tel: ["0422 555 310"] }]);
    vi.stubGlobal("navigator", { contacts: { select, getProperties: async () => ["name", "tel"] } });
    expect((await fromPhone())[0]).toMatchObject({ first: "Tom" });
    expect(select).toHaveBeenCalledWith(["name", "tel"], { multiple: true });
  });

  it("isn't offered where there is none", () => {
    vi.stubGlobal("navigator", {});
    expect(phonePicker()).toBeNull();
  });
});
