import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import type { TodayBrief, TodayData } from "@/api/today";

import { Brief } from "./Brief";

const brief = (over: Partial<TodayBrief> = {}): TodayBrief => ({
  lines: [
    { facts: ["day"], section: "events", parts: [["Dentist", "/calendar?event=1"], [" at 10, then ", null], ["Call with Sam", "/calendar?event=2"], [" at 2.", null]] },
    { facts: ["due"], section: "tasks", parts: [["Call <b>the bank</b>", "/apps/tasks/f?task=1"], [" is due today.", null]] },
  ],
  text: "Dentist at 10, then Call with Sam at 2. Call <b>the bank</b> is due today.",
  action: null, by: "rules", model: null, pending: false, offer: null, gaps: [], ...over,
});

const html = (b: TodayBrief | null, over: Partial<TodayData> = {}) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Brief data={{ greeting: "Good morning, Ann", brief: b, ...over } as TodayData} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const plain = (s: string) => s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").replace(/&#x27;/g, "'").trim();

describe("the brief", () => {
  it("greets, says it, and links each thing to its own place", () => {
    const got = html(brief());
    expect(plain(got)).toBe("Good morning, Ann.Dentist at 10, then Call with Sam at 2. Call &lt;b&gt;the bank&lt;/b&gt; is due today.");
    expect([...got.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(["/calendar?event=1", "/calendar?event=2", "/apps/tasks/f?task=1"]);
    expect(got).not.toContain("<button");
  });

  it("only greets when there is nothing to go by", () => {
    expect(plain(html(null))).toBe("Good morning, Ann.");
  });

  it("has one button and a way to put it away", () => {
    const got = html(brief({ action: { key: "k", kind: "move", label: "Move to tomorrow", url: null, fact: "due" } }));
    expect([...got.matchAll(/<button[^>]*>([^<]+)/g)].map((m) => m[1])).toEqual(["Move to tomorrow", "Not now"]);
  });

  it("says what couldn't be read", () => {
    expect(plain(html(brief({ gaps: ["your calendar", "your mail"] })))).toContain("Couldn't read your calendar or your mail just now.");
  });

  it("names the model it offers, and doesn't ask while Suggestions does", () => {
    const offer = { provider_id: "p", model_id: "small-one" };
    expect(plain(html(brief({ offer })))).toContain("Let small-one put this in better words?");
    expect(plain(html(brief({ offer }), { suggestions: { on: false, items: [], more: 0 } }))).not.toContain("small-one");
  });
});
