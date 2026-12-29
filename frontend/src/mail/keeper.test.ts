// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DraftSave, ServerDraft } from "./api";
import { bringBackAsides, DraftKeeper, moveOldDrafts, sameWords, type Words } from "./keeper";

const words = (html = "", more: Partial<Words> = {}): Words => ({ account_id: "a1", to: "sam@example.com", cc: "", bcc: "", subject: "Hedge", html, text: html, from_alias: "", from_files: [], ...more });

/** The server, as far as drafts go: one version each, and an older one is refused. */
function server() {
  const kept = new Map<string, ServerDraft>();
  const asDraft = (id: string, b: DraftSave, version: number): ServerDraft => ({ id, version, device: b.device, updated_at: "", account_id: b.account_id, reply_to: b.reply_to, forward_of: b.forward_of, thread_key: b.thread_key, to: b.to, cc: b.cc, bcc: b.bcc, subject: b.subject, html: b.html, from_alias: b.from_alias, files: [], from_files: [] });
  const no = (status: number, draft?: ServerDraft) => Object.assign(new Error(String(status)), { response: { status, data: { detail: draft ? { message: "", draft } : "" } } });
  const api = {
    down: false,
    kept,
    async saveDraft(id: string, b: DraftSave) {
      if (api.down) throw new Error("offline");
      const was = kept.get(id);
      if (!was && b.base) throw no(404);
      if (was && was.html === b.html && was.to === b.to) return { id, version: was.version, updated_at: "" };
      if (was && was.version !== b.base) throw no(409, was);
      kept.set(id, asDraft(id, b, (was?.version ?? 0) + 1));
      return { id, version: kept.get(id)!.version, updated_at: "" };
    },
    async getDraft(id: string) {
      const got = kept.get(id);
      if (!got) throw no(404);
      return got;
    },
    addDraftFile: vi.fn(async (id: string, _base: number, file: File) => {
      const was = kept.get(id)!;
      const f = { id: `f${was.files.length + 1}`, name: file.name, mime: file.type, size: 1 };
      kept.set(id, { ...was, version: was.version + 1, files: [...was.files, f] });
      return { file: f, version: was.version + 1 };
    }),
    dropDraftFile: vi.fn(),
    saveDraftAsPageCloses: vi.fn(),
  };
  return api;
}

function device(api: ReturnType<typeof server>, id = "d1", version = 0, from = words()) {
  const told = { newer: [] as ServerDraft[], split: [] as (ServerDraft | null)[], gone: 0, states: [] as string[] };
  const keeper = new DraftKeeper({
    id, version, words: from, files: [], answers: {}, who: "me", api: api as never, device: "your phone",
    onState: (s) => told.states.push(s), onNewer: (d) => told.newer.push(d), onSplit: (d) => told.split.push(d), onFiles: () => undefined, onGone: () => { told.gone += 1; },
  });
  return { keeper, told };
}

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
afterEach(() => vi.useRealTimers());

describe("a draft that follows you", () => {
  it("saves once you pause, and keeps nothing here after that", async () => {
    const api = server();
    const { keeper } = device(api);
    keeper.changed(words("Hello"));
    expect(localStorage.length).toBe(1);
    await vi.advanceTimersByTimeAsync(1300);
    expect(api.kept.get("d1")?.html).toBe("Hello");
    expect(keeper.version).toBe(1);
    expect(localStorage.length).toBe(0);
  });

  it("makes nothing on the server when nothing was written", async () => {
    const api = server();
    const { keeper } = device(api);
    keeper.changed(words());
    await keeper.close();
    expect(api.kept.size).toBe(0);
  });

  it("takes in what another device wrote, while nothing is unsaved here", async () => {
    const api = server();
    const phone = device(api);
    phone.keeper.changed(words("Hello"));
    await phone.keeper.save();
    const computer = device(api, "d1", 1, words("Hello"));
    phone.keeper.changed(words("Hello there"));
    await phone.keeper.save();
    await computer.keeper.look();
    expect(computer.told.newer.map((d) => d.html)).toEqual(["Hello there"]);
    expect(computer.keeper.version).toBe(2);
  });

  it("loses neither side when both have been written in", async () => {
    const api = server();
    const phone = device(api);
    phone.keeper.changed(words("Hello"));
    await phone.keeper.save();
    const computer = device(api, "d1", 1, words("Hello"));
    phone.keeper.changed(words("Hello from the phone"));
    await phone.keeper.save();
    computer.keeper.changed(words("Hello from the computer"));
    await computer.keeper.save();
    expect(computer.told.split[0]?.html).toBe("Hello from the phone");
    expect(computer.keeper.id).not.toBe("d1");
    expect([...api.kept.values()].map((d) => d.html).sort()).toEqual(["Hello from the computer", "Hello from the phone"]);
    // And it carries on under its own name.
    computer.keeper.changed(words("Hello from the computer, again"));
    await computer.keeper.save();
    expect(api.kept.size).toBe(2);
  });

  it("keeps what you wrote when the draft was sent or thrown away elsewhere", async () => {
    const api = server();
    const { keeper, told } = device(api, "gone", 3, words("Before"));
    keeper.changed(words("Before and after"));
    await keeper.save();
    expect(told.split).toEqual([null]);
    expect([...api.kept.values()].map((d) => d.html)).toEqual(["Before and after"]);
  });

  it("says so when it was thrown away elsewhere and nothing new is here", async () => {
    const { keeper, told } = device(server(), "gone", 3, words("Before"));
    await keeper.look();
    expect(told.gone).toBe(1);
  });

  it("tries again after a lost connection, and holds on to the words meanwhile", async () => {
    const api = server();
    const { keeper, told } = device(api);
    api.down = true;
    keeper.changed(words("On the train"));
    await vi.advanceTimersByTimeAsync(1300);
    expect(told.states.at(-1)).toBe("waiting");
    expect(localStorage.length).toBe(1);
    api.down = false;
    await vi.advanceTimersByTimeAsync(8100);
    expect(api.kept.get("d1")?.html).toBe("On the train");
    expect(localStorage.length).toBe(0);
  });

  it("puts a draft there first, to hold a file", async () => {
    const api = server();
    const { keeper } = device(api);
    await keeper.addFile(new File(["x"], "Plan.pdf", { type: "application/pdf" }));
    expect(api.kept.get("d1")?.files.map((f) => f.name)).toEqual(["Plan.pdf"]);
    expect(keeper.version).toBe(2);
    keeper.changed(words("With the plan"));
    await keeper.save();
    expect(keeper.version).toBe(3);
  });
});

describe("words that never got to the server", () => {
  const aside = (id: string, html: string, version: number, at: number) => localStorage.setItem(`mail-writing:me:${id}`, JSON.stringify({ words: words(html), answers: {}, version, at }));

  it("get there the next time, but not out of a window you're writing in", async () => {
    const api = server();
    aside("old", "From yesterday", 0, 0);
    aside("live", "Being written", 0, 990_000);
    expect(await bringBackAsides("me", api, 1_000_000)).toBe(1);
    expect([...api.kept.keys()]).toEqual(["old"]);
    expect(localStorage.getItem("mail-writing:me:live")).not.toBeNull();
  });

  it("land beside a draft that has moved on", async () => {
    const api = server();
    api.kept.set("d1", { ...(await (async () => { await api.saveDraft("d1", { base: 0, html: "Newer", to: "x" } as DraftSave); return api.kept.get("d1")!; })()), version: 5 });
    aside("d1", "Older, unsaved", 2, 0);
    await bringBackAsides("me", api, 1_000_000);
    expect([...api.kept.values()].map((d) => d.html).sort()).toEqual(["Newer", "Older, unsaved"]);
  });

  it("stay here while there's no connection", async () => {
    const api = server();
    api.down = true;
    aside("d1", "Kept", 0, 0);
    expect(await bringBackAsides("me", api, 1_000_000)).toBe(0);
    expect(localStorage.length).toBe(1);
  });

  it("move over from before drafts followed you, once", async () => {
    const api = server();
    localStorage.setItem("mail-draft:new", JSON.stringify({ account_id: "a1", to: "kim@example.com", subject: "Dinner", html: "<p>Friday?</p>" }));
    localStorage.setItem("mail-draft:m1", JSON.stringify({ account_id: "a1", to: "", subject: "", html: "<p></p>" }));
    localStorage.setItem("mail-draft:m2", JSON.stringify({ account_id: "someone-else", to: "x@example.com", html: "<p>Hi</p>" }));
    expect(await moveOldDrafts(["a1"], api)).toBe(1);
    expect(await moveOldDrafts(["a1"], api)).toBe(0);
    expect([...api.kept.values()].map((d) => [d.to, d.html])).toEqual([["kim@example.com", "<p>Friday?</p>"]]);
    expect(localStorage.getItem("mail-draft:m2")).not.toBeNull();
  });
});

it("knows the same words when it sees them", () => {
  expect(sameWords(words("a"), words("a", { text: "other plain text" }))).toBe(true);
  expect(sameWords(words("a"), words("a", { from_files: [{ id: "1", name: "x" }] }))).toBe(false);
});
