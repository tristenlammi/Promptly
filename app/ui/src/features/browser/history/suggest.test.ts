import { describe, expect, it } from "vitest";
import type { PpBookmark, PpWebTab } from "@/lib/shell";
import type { Answer, Start } from "./api";
import { askable, complete, fits, fold, keyOf, MOST, pieces, spoken, suggest, withOwn, wordsOf, type Around, type Suggestion } from "./suggest";

const start = (text: string, more: Partial<Start> = {}): Start => ({ text, url: `https://${text}/`, score: 1, visits: 5, typed: 1, ...more });
const mark = (url: string, title = ""): PpBookmark => ({ id: url, url, title });
const tab = (id: number, url: string, title: string, app?: string) => ({ id, url, title, app }) as PpWebTab;
const around = (more: Partial<Around> = {}): Around => ({ tabs: [], active: null, marks: [], apps: [], server: "https://home.example", ...more });
const answer = (more: Partial<Answer> = {}): Answer => ({ typed: null, pages: [], starts: [], ...more });
const page = (n: number, url: string, title: string, score = 2) => ({ page: n, url, title, score });

describe("the rest of an address", () => {
  it("is filled in for a site somebody goes to", () => {
    expect(complete("exa", [start("example.org")], [])).toEqual({ rest: "mple.org", url: "https://example.org/" });
    expect(complete("www.Exa", [start("example.org")], [])?.rest).toBe("mple.org");
    expect(complete("https://exa", [start("example.org")], [])?.rest).toBe("mple.org");
  });

  it("takes the one used most, and not one that was only passed by", () => {
    expect(complete("e", [start("example.org"), start("extra.example", { score: 4 })], [])?.url).toBe("https://extra.example/");
    expect(complete("e", [start("example.org", { typed: 0, visits: 2 })], [])).toBeNull();
    expect(complete("e", [start("example.org", { typed: 0, visits: 3 })], [])).not.toBeNull();
  });

  it("knows the ports of a home server", () => {
    const home = [start("192.168.1.10:7878", { url: "http://192.168.1.10:7878/" })];
    expect(complete("192", home, [])).toEqual({ rest: ".168.1.10:7878", url: "http://192.168.1.10:7878/" });
    expect(complete("192.168.1.10:", home, [])?.rest).toBe("7878");
    expect(complete("192.168.1.10:7", home, [])?.rest).toBe("878");
  });

  it("never makes another address of one that may be whole", () => {
    const home = [start("192.168.1.10:8080"), start("192.168.1.10"), start("nas:8080"), start("localhost:3000")];
    for (const whole of ["192.168.1.1", "192.168.1.10", "192.168.1.10:80", "nas:80", "localhost"]) expect(complete(whole, home, []), whole).toBeNull();
    expect(complete("example.org/", [start("example.org/docs")], [])).toBeNull();
    // One they know as it stands is what they mean.
    expect(complete("example.co", [start("example.co", { score: 0.1 }), start("example.com", { score: 9 })], [])).toBeNull();
  });

  it("is not for words", () => {
    for (const no of ["", " ", "exa mple", " exa", "exa?", "[::1"]) expect(complete(no, [start("example.org")], [])).toBeNull();
  });

  it("goes on to a page, written as its address is", () => {
    const docs = [start("example.org/docs/start", { url: "https://www.example.org/Docs/Start" })];
    expect(complete("example.org/do", docs, [])).toEqual({ rest: "cs/Start", url: "https://www.example.org/Docs/Start" });
  });

  it("comes from bookmarks too", () => {
    const marks = [mark("https://www.example.org/deep/page?x=1")];
    expect(complete("exa", [], marks)).toEqual({ rest: "mple.org", url: "https://www.example.org/" });
    expect(complete("example.org/de", [], marks)).toBeNull();
    expect(complete("http://exa", [], marks)).toBeNull();
  });
});

describe("the list", () => {
  it("begins with what Enter does, then the search", () => {
    const filled = { rest: "mple.org", url: "https://example.org/" };
    const list = suggest("exa", answer({ pages: [page(1, "https://example.org/", "Example")] }), around(), filled);
    expect(list.map((s) => [s.kind, s.title, s.fill])).toEqual([
      ["go", "Example", "example.org"],
      ["search", "exa", "exa"],
    ]);
    expect(list[0]!.page).toBe(1);
    expect(suggest("pizza", answer(), around(), null).map((s) => s.kind)).toEqual(["search"]);
    expect(suggest("192.168.1.10:81", answer({ typed: "http://192.168.1.10:81/" }), around(), null).map((s) => s.kind)).toEqual(["go", "search"]);
  });

  it("shows the same page once, as what is most use", () => {
    const list = suggest(
      "news",
      answer({ pages: [page(1, "http://www.news.example/", "News")] }),
      around({ tabs: [tab(4, "https://news.example/#top", "News today")], marks: [mark("https://news.example", "My news")] }),
      null,
    );
    expect(list.slice(1)).toMatchObject([{ kind: "tab", tab: 4, star: true, page: 1 }]);
  });

  it("leaves out the tab that is in front, but not its page", () => {
    const tabs = [tab(4, "https://news.example/", "News")];
    expect(suggest("news", answer(), around({ tabs, active: 4 }), null)).toHaveLength(1);
    const list = suggest("news", answer({ pages: [page(1, "https://news.example/", "News")] }), around({ tabs, active: 4 }), null);
    expect(list[1]).toMatchObject({ kind: "history" });
  });

  it("says of a filled in address that a tab has it", () => {
    const tabs = [tab(4, "https://news.example/", "News")];
    const list = suggest("new", answer(), around({ tabs }), { rest: "s.example", url: "https://news.example/" });
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ kind: "go", tab: 4 });
  });

  it("offers the chosen Promptly apps, and one that is open as its tab", () => {
    const apps = ["calendar", "mail"];
    expect(suggest("cal", answer(), around({ apps }), null)[1]).toMatchObject({ kind: "app", app: "calendar" });
    expect(suggest("photos", answer(), around({ apps }), null)).toHaveLength(1);
    expect(suggest("cal", answer(), around({ apps, server: null }), null)).toHaveLength(1);
    const tabs = [tab(7, "https://home.example/calendar/", "Calendar", "calendar")];
    expect(suggest("cal", answer(), around({ apps, tabs }), null).slice(1)).toMatchObject([{ kind: "tab", tab: 7, app: "calendar" }]);
  });

  it("puts what is used much before a bookmark, and a bookmark before a page seen once", () => {
    const list = suggest(
      "garden",
      answer({ pages: [page(1, "https://often.example/", "Garden", 6), page(2, "https://once.example/", "Garden", 1.6)] }),
      around({ marks: [mark("https://kept.example/", "Garden")] }),
      null,
    );
    expect(list.slice(1).map((s) => s.fill)).toEqual(["often.example", "kept.example", "once.example"]);
  });

  it("is never longer than fits, and with nothing typed only what is used most", () => {
    const pages = Array.from({ length: 20 }, (_, n) => page(n, `https://example.org/${n}`, "Page", 20 - n));
    expect(suggest("page", answer({ pages }), around(), null)).toHaveLength(8);
    const none = suggest("", answer({ pages }), around({ marks: [mark("https://a.example/")] }), null);
    expect(none[0]).toMatchObject({ kind: "history", page: 0 });
  });
});

describe("words", () => {
  it("fit wherever they stand, best at the beginning", () => {
    const of = (text: string, url: string, title: string) => fits(wordsOf(text), url, title);
    expect(of("mail", "https://www.mail.example/", "")).toBe(1);
    expect(of("mail", "https://a.example/", "Your mail")).toBe(0.75);
    expect(of("mail", "https://airmail.example/", "")).toBe(0.4);
    expect(of("ma", "https://airmail.example/", "")).toBe(0);
    expect(of("mail zurich", "https://mail.example/", "Zürich")).toBeGreaterThan(0.9);
    expect(of("mail oslo", "https://mail.example/", "Zürich")).toBe(0);
  });

  it("are marked in the text as it is written", () => {
    expect(pieces("Trains to Zürich", wordsOf("zuri tra"))).toEqual([
      { text: "Tra", hit: true },
      { text: "ins to ", hit: false },
      { text: "Züri", hit: true },
      { text: "ch", hit: false },
    ]);
    expect(fold("İŁ🙂é")).toHaveLength("İŁ🙂é".length);
  });

  it("addresses are said without what nobody says", () => {
    expect(spoken("https://www.example.org/")).toBe("example.org");
    expect(spoken("http://192.168.1.10:7878/")).toBe("192.168.1.10:7878");
    expect(keyOf("https://www.example.org/a/#more")).toBe(keyOf("http://example.org/a"));
    expect(keyOf("https://example.org/#/a")).not.toBe(keyOf("https://example.org/#/b"));
  });
});

describe("the person's own notes and files", () => {
  it("are asked for by words, and never by an address", () => {
    for (const yes of ["kettle", "boiler manual 2024", "what is v1.2 about"]) expect(askable(yes), yes).toBe(true);
    for (const no of ["ke", "example.org", "https://x", "nas:81", "192.168.1.4", "me@example.org", "about:blank", "file:///c", "C:\\x"]) expect(askable(no), no).toBe(false);
  });

  it("stand below the rest, in at most three lines", () => {
    const line = (n: number, kind: Suggestion["kind"] = "history"): Suggestion => ({ key: `${kind}${n}`, kind, title: `${n}`, url: `u${kind}${n}`, fill: "" });
    const all = Array.from({ length: MOST }, (_, i) => line(i));
    const got = withOwn(all, [1, 2, 3, 4].map((n) => line(n, "note")));
    expect(got).toHaveLength(MOST);
    expect(got.slice(-3).map((s) => s.key)).toEqual(["note1", "note2", "note3"]);
    expect(withOwn([line(1)], [{ ...line(1), key: "own" }])).toHaveLength(1);
  });
});
