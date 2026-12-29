import { describe, expect, it } from "vitest";

import { readPerson, splitName } from "./readPerson";

describe("a person from one line", () => {
  it("reads a name, a number and where you met", () => {
    expect(readPerson("Nina Park, 0412 555 777, met at swimming")).toEqual({
      full_name: "Nina Park",
      phones: [{ label: "mobile", value: "0412 555 777" }],
      remember: ["Met at swimming"],
    });
  });

  it("knows what someone is to you", () => {
    expect(readPerson("Tom the plumber 0422 555 310")).toMatchObject({ full_name: "Tom", relation: "Plumber", phones: [{ value: "0422 555 310" }] });
    expect(readPerson("Helen Marsh (mum)\nhelen.marsh@example.com")).toMatchObject({ full_name: "Helen Marsh", relation: "Mum", emails: [{ value: "helen.marsh@example.com" }] });
    expect(readPerson("Nina from swimming")).toEqual({ full_name: "Nina", remember: ["From swimming"] });
  });

  it("reads a pasted signature", () => {
    const p = readPerson("Grace Lim\nTeacher\nPhone: +61 8 5550 4410\nEmail: grace.lim@example.com\nwww.littleacorns.example\n14 Wattle Street, Unley 5061");
    expect(p).toMatchObject({
      full_name: "Grace Lim",
      relation: "Teacher",
      phones: [{ value: "+61 8 5550 4410" }],
      emails: [{ value: "grace.lim@example.com" }],
      websites: [{ value: "https://www.littleacorns.example" }],
      addresses: [{ street: "14 Wattle Street", city: "Unley", postcode: "5061" }],
    });
  });

  it("takes a birthday for a day, not for a phone number", () => {
    expect(readPerson("Leo, born 12/09/1994")).toMatchObject({ full_name: "Leo", birthday: "1994-09-12" });
    expect(readPerson("Leo, birthday 12 September").birthday).toBe("--09-12");
    expect(readPerson("Leo, born 12/09/1994").phones).toBeUndefined();
  });

  it("loses nothing that was typed", () => {
    expect(readPerson("Sam, climbs on Tuesdays, allergic to nuts").remember).toEqual(["Climbs on Tuesdays", "Allergic to nuts"]);
    expect(readPerson("")).toEqual({});
    expect(readPerson("BEGIN:VCARD\nVERSION:3.0\nN:Park;Nina;;;\nFN:Nina Park\nTEL:0412555777\nEND:VCARD")).toMatchObject({ first: "Nina", last: "Park" });
  });

  it("splits a name", () => {
    expect(splitName("Dr Anita Maria Rao")).toEqual({ prefix: "Dr", first: "Anita", middle: "Maria", last: "Rao" });
    expect(splitName("Cher")).toEqual({ prefix: "", first: "Cher", middle: "", last: "" });
  });
});
