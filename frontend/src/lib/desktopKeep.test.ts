// What the desktop app's browser can have this page do (lib/desktopKeep.ts).
import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn();
const get = vi.fn();
const upload = vi.fn();
vi.mock("@/api/client", () => ({ apiClient: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) } }));
const search = vi.fn();
vi.mock("@/api/files", () => ({ filesApi: { upload: (...a: unknown[]) => upload(...a), search: (...a: unknown[]) => search(...a) } }));

import { keep, offerKeeping } from "./desktopKeep";

beforeEach(() => {
  for (const f of [post, get, upload, search]) f.mockReset();
});

describe("what the desktop app can ask for", () => {
  it("sends each kind to its own place, and knows no others", async () => {
    post.mockResolvedValue({ data: { status: "saved" } });
    get.mockResolvedValue({ data: { country: "AU" } });
    expect(await keep("recipe", { url: "u" })).toEqual({ ok: true, data: { status: "saved" } });
    await keep("clip", { to: "note" });
    await keep("translate", { text: "x" });
    await keep("translate-page", { blocks: [["x"]], to: "English" });
    await keep("apps", { tool: "use_item", args: { a: 1 }, allowed: "yes", who: "x" });
    expect(post).toHaveBeenLastCalledWith("/clips/apps", { tool: "use_item", args: { a: 1 }, allowed: false }, expect.anything());
    await keep("apps", { tool: "read_file", place: "projects" });
    expect(post).toHaveBeenLastCalledWith("/clips/apps", { tool: "read_file", args: {}, allowed: false, place: "projects" }, expect.anything());
    expect(await keep("rates", null)).toEqual({ ok: true, data: { country: "AU" } });
    expect(post.mock.calls.map((c) => c[0])).toEqual(["/items/k/mealplan/save", "/clips", "/clips/translate", "/clips/translate-page", "/clips/apps", "/clips/apps"]);
    for (const k of ["delete", "constructor", "__proto__", "", null, 3]) expect((await keep(k, {})).ok).toBe(false);
  });

  it("finds notes and files by what is typed, and one without the other", async () => {
    get.mockResolvedValue({ data: { notes: [{ id: "n1", title: "Kettle guide" }, { id: "n2", title: "", snippet: "the kettle" }] } });
    search.mockResolvedValue({ hits: [{ file: { id: "f1", filename: "Kettle.pdf" }, breadcrumb: "My files / Home" }] });
    const r = await keep("find", { text: " kettle " });
    expect(r).toEqual({
      ok: true,
      data: {
        found: [
          { kind: "note", title: "Kettle guide", where: "Notes", href: "/notes/n/n1" },
          { kind: "note", title: "the kettle", where: "Notes", href: "/notes/n/n2" },
          { kind: "file", title: "Kettle.pdf", where: "My files / Home", href: "/files/f/f1" },
        ],
      },
    });
    expect(get).toHaveBeenCalledWith("/notes", expect.objectContaining({ params: { q: "kettle", limit: 3 } }));
    get.mockRejectedValue(new Error("off"));
    expect((await keep("find", { text: "kettle" })).ok).toBe(true);
    get.mockClear();
    expect(await keep("find", { text: "ke" })).toEqual({ ok: true, data: { found: [] } });
    expect(get).not.toHaveBeenCalled();
  });

  it("lets the app's own vault in, by its code and nothing else", async () => {
    post.mockResolvedValue({ data: "" });
    get.mockResolvedValue({ data: { id: "u1", email: "private" } });
    expect(await keep("vault-connect", { code: "ABCD-1234" })).toEqual({ ok: true, data: {} });
    expect(post.mock.calls[0][0]).toBe("/passwords/connect/code/ABCD-1234/approve");
    for (const code of ["", "../../x", "a b c d", 5, undefined]) expect((await keep("vault-connect", { code })).ok).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
    expect(await keep("whoami", {})).toEqual({ ok: true, data: { id: "u1" } });
  });

  it("gets the app a ticket for the person's other computers", async () => {
    post.mockResolvedValue({ data: { ticket: "t1" } });
    expect(await keep("borrow", {})).toEqual({ ok: true, data: { ticket: "t1" } });
    expect(post).toHaveBeenCalledWith("/computer-models/borrow", undefined, expect.anything());
  });

  it("makes a PDF a file with a name a file can have", async () => {
    upload.mockResolvedValue({ id: "f1", filename: "A b.pdf" });
    const r = await keep("pdf", { data: btoa("%PDF-1.7 x"), title: 'A/ "b"?' });
    expect(r).toEqual({ ok: true, data: { to: "pdf", id: "f1", title: "A b.pdf", href: "/files/f/f1" } });
    const [scope, file] = upload.mock.calls[0] as [string, File];
    expect([scope, file.name, file.type]).toEqual(["mine", "A b.pdf", "application/pdf"]);
    expect((await keep("pdf", { data: btoa("<html>") })).ok).toBe(false);
  });

  it("says in words what went wrong", async () => {
    const fail = (status?: number, detail?: unknown) => post.mockRejectedValueOnce({ isAxiosError: true, response: status ? { status, data: { detail } } : undefined });
    const said = async () => ((await keep("clip", {})) as { error: string }).error;
    fail(413, "That's too long for a note.");
    expect(await said()).toBe("That's too long for a note.");
    fail(404, "Not Found");
    expect(await said()).toMatch(/doesn't have this yet/);
    fail(422, [{ msg: "x" }]);
    expect(await said()).toMatch(/couldn't use that/);
    fail();
    expect(await said()).toMatch(/didn't answer/);
  });

  it("is there only while it is offered", () => {
    vi.stubGlobal("window", {});
    const stop = offerKeeping();
    expect((window as unknown as Record<string, unknown>).__promptlyDesktopKeep).toBeTypeOf("function");
    stop();
    expect("__promptlyDesktopKeep" in window).toBe(false);
    vi.unstubAllGlobals();
  });
});
