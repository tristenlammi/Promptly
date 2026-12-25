// @vitest-environment jsdom
// Learning a sign-in page from someone signing in on it (DECISIONS D155 to D158).
import { beforeEach, describe, expect, it } from "vitest";

import type { SiteRule } from "../model";
import { analyzePage } from "./classify";
import { cleanBoxes, lessonFor, MAX_LOOKS, MAX_MISSES, type Miss, TypingWatch, withLesson, withMiss } from "./learn";
import { applyRule, learntFits, ruleForHost } from "./rules";

const $ = (s: string) => document.querySelector(s) as HTMLInputElement;
const page = (html: string) => {
  document.body.innerHTML = html;
  // jsdom has no layout: everything counts as drawn.
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;
};
const type = (w: TypingWatch, sel: string, text: string) => {
  for (const ch of text) {
    w.keydown($(sel), ch);
    $(sel).value += ch;
    w.input($(sel), "insertText", ch);
  }
};
const never = () => false;
const always = () => true;

beforeEach(() => page(""));

describe("which boxes someone typed in", () => {
  const ODD = `<p>A</p><input id="one"><p>B</p><input id="two" type="password">`;

  it("a username and a password box", () => {
    page(ODD);
    const w = new TypingWatch(document);
    type(w, "#one", "ana");
    type(w, "#two", "Pw-1");
    const l = w.lesson(never, always, never);
    expect(l?.boxes).toEqual({ username: "#one", password: "#two" });
    expect(l?.guess).toBe(false);
    // Only a new key makes another.
    expect(w.lesson(never, always, never)).toBeNull();
  });

  it("nothing that a page put there itself", () => {
    page(ODD);
    const w = new TypingWatch(document);
    // execCommand("insertText") makes an input event the browser calls trusted, with no key.
    $("#one").value = "ana";
    w.input($("#one"), "insertText", "ana");
    $("#two").value = "Pw-1";
    w.input($("#two"), "insertText", "Pw-1");
    expect(w.lesson(never, always, always)).toBeNull();
    // A key in one box doesn't vouch for text in another, or for a whole password at once.
    w.keydown($("#one"), "a");
    $("#two").value = "Pw-1x";
    w.input($("#two"), "insertText", "x");
    expect(w.lesson(never, always, always)).toBeNull();
    page(ODD);
    const w2 = new TypingWatch(document);
    w2.keydown($("#two"), "P");
    $("#two").value = "Pw-1";
    w2.input($("#two"), "insertText", "Pw-1");
    expect(w2.lesson(never, always, always)).toBeNull();
  });

  it("a paste counts, and the browser's own filling doesn't", () => {
    page(ODD);
    const w = new TypingWatch(document);
    $("#two").value = "Pw-1";
    w.input($("#two"), "insertFromPaste", null);
    expect(w.lesson(never, always, never)?.boxes).toEqual({ password: "#two" });
    page(ODD);
    const w2 = new TypingWatch(document);
    $("#two").value = "Pw-1";
    w2.input($("#two"), undefined, undefined);
    expect(w2.lesson(never, always, never)).toBeNull();
  });

  it("not a box we can fill already, one a fill would refuse, or two password boxes", () => {
    page(ODD);
    const w = new TypingWatch(document);
    type(w, "#two", "Pw-1");
    expect(w.lesson((el) => el === $("#two"), always, never)).toBeNull();
    expect(w.lesson(never, never, never)).toBeNull();
    page(ODD + `<input id="three" type="password">`);
    const w2 = new TypingWatch(document);
    type(w2, "#two", "Pw-1");
    expect(w2.lesson(never, always, never)).toBeNull();
  });

  it("a password box shown as text is remembered as a password box", () => {
    page(`<div><input type="password"></div>`);
    const w = new TypingWatch(document);
    type(w, "input", "Pw-1");
    $("input").setAttribute("type", "text");
    expect(w.lesson(never, always, never)?.boxes.password).toMatch(/\[type="password"\]$/);
  });

  it("two plain boxes are only a guess, and one needs a page that says it's a sign-in", () => {
    page(`<input id="one"><input id="two">`);
    const w = new TypingWatch(document);
    type(w, "#one", "ana");
    expect(w.lesson(never, always, never)).toBeNull();
    expect(w.lesson(never, always, always)?.boxes).toEqual({ username: "#one" });
    type(w, "#two", "Pw-1");
    expect(w.lesson(never, always, never)).toMatchObject({ guess: true, boxes: { username: "#one", password: "#two" } });
  });

  it("stops after a few looks", () => {
    page(ODD);
    const w = new TypingWatch(document);
    for (let i = 0; i < MAX_LOOKS; i++) {
      type(w, "#two", "x");
      expect(w.lesson(never, always, never)).not.toBeNull();
    }
    type(w, "#two", "x");
    expect(w.lesson(never, always, never)).toBeNull();
  });
});

describe("against what's saved", () => {
  const logins = [{ username: "ana", password: "Pw-1" }, { username: "bob", password: "Pw-2" }];
  const boxes = { username: "#u", password: "#p" };

  it("the password has to be exactly right, and the username too to be learnt", () => {
    expect(lessonFor(logins, { username: "ana", password: "Pw-1", boxes, guess: false })).toEqual(boxes);
    expect(lessonFor(logins, { username: "ana", password: "pw-1", boxes, guess: false })).toBeNull();
    expect(lessonFor(logins, { username: "ana", password: "Pw-2", boxes, guess: false })).toEqual({ password: "#p" });
    expect(lessonFor(logins, { username: "Ana", password: "Pw-1", boxes, guess: false })).toEqual({ password: "#p" });
    expect(lessonFor([{ username: "ana" }], { username: "ana", boxes, guess: false })).toBeNull();
  });

  it("a guess takes both", () => {
    expect(lessonFor(logins, { username: "ana", password: "Pw-1", boxes, guess: true })).toEqual(boxes);
    expect(lessonFor(logins, { username: "ana", password: "Pw-2", boxes, guess: true })).toBeNull();
  });

  it("the username step before, once the password proves whose it was", () => {
    const step = { username: "ana", box: "#first" };
    expect(lessonFor(logins, { password: "Pw-1", boxes: { password: "#p" }, guess: false }, step)).toEqual({ username: "#first", password: "#p" });
    // The password step was one we could read, so only the first box is news.
    expect(lessonFor(logins, { password: "Pw-1", boxes: {}, guess: false }, step)).toEqual({ username: "#first" });
    expect(lessonFor(logins, { password: "Pw-2", boxes: {}, guess: false }, step)).toBeNull();
    expect(lessonFor(logins, { username: "bob", password: "Pw-1", boxes: {}, guess: false }, step)).toBeNull();
  });

  it("only two selectors come out of what a page sent", () => {
    expect(cleanBoxes({ username: "#u", password: 5, never: true, submit: "#x" })).toEqual({ username: "#u" });
    expect(cleanBoxes({ password: "x".repeat(301) })).toEqual({});
    expect(cleanBoxes(null)).toEqual({});
  });
});

describe("the rule it makes", () => {
  it("is marked, keeps the step it didn't see, and isn't written twice", () => {
    const first = withLesson(undefined, "192.168.1.10:8080", { password: "#p" })!;
    expect(first).toEqual({ host: "192.168.1.10:8080", password: "#p", learnt: true });
    expect(withLesson(first, first.host, { password: "#p" })).toBeNull();
    expect(withLesson(first, first.host, { username: "#u" })).toEqual({ ...first, username: "#u" });
    expect(withLesson(first, first.host, { password: "#new" })?.password).toBe("#new");
  });

  it("is for one host and port, and never before one shown by hand", () => {
    const learnt: SiteRule = { host: "nas.example", password: "#l", learnt: true };
    const onPort: SiteRule = { host: "nas.example:8080", password: "#lp", learnt: true };
    const taught: SiteRule = { host: "nas.example", password: "#t" };
    expect(ruleForHost([learnt, onPort], "nas.example")).toBe(learnt);
    expect(ruleForHost([learnt, onPort], "nas.example", "8080")).toBe(onPort);
    expect(ruleForHost([learnt], "nas.example", "9000")).toBeNull();
    expect(ruleForHost([learnt], "sub.nas.example")).toBeNull();
    expect(ruleForHost([learnt, onPort, taught], "nas.example", "8080")).toBe(taught);
    expect(ruleForHost([learnt, taught], "nas.example")).toBe(taught);
  });

  it("doesn't stand in the way of a form we can read", () => {
    page(`<form><input name="user"><input type="password" name="pw"><button>Log in</button></form>`);
    const { forms } = analyzePage(document, { noLayout: true });
    const old: SiteRule = { host: "x.example", username: '[name="user"]', password: "#gone", learnt: true };
    expect(learntFits(old, applyRule(document, old)!, forms)).toBe(false);
    expect(learntFits({ host: "x.example", username: '[name="user"]', learnt: true }, applyRule(document, { host: "x.example", username: '[name="user"]' })!, forms)).toBe(false);
    expect(learntFits(old, applyRule(document, old)!, [])).toBe(true);
    // A person's own choice stands.
    expect(learntFits({ ...old, learnt: undefined }, applyRule(document, old)!, forms)).toBe(true);
  });
});

describe("the count of pages that didn't work", () => {
  it("one row a host, the latest first, and no more than fifty", () => {
    let list: Miss[] = [];
    for (let i = 0; i < MAX_MISSES + 5; i++) list = withMiss(list, `s${i}.example`, new Date("2026-12-24T10:00:00Z"));
    list = withMiss(list, "s54.example", new Date("2026-12-25T10:00:00Z"));
    list = withMiss(list, "s20.example", new Date("2026-12-25T10:00:00Z"));
    expect(list).toHaveLength(MAX_MISSES);
    expect(list[0]).toEqual({ host: "s20.example", count: 2, last: "2026-12-25" });
    expect(list.some((m) => m.host === "s0.example")).toBe(false);
  });
});
