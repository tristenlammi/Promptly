// The script the desktop app puts in every page of its browser window, run here in a page: what
// an agent may see and fill in of a sign-in form.
import { beforeEach, describe, expect, it, vi } from "vitest";
import DRIVER from "../../../shell/src-tauri/src/browser_driver.js?raw";

interface Driver {
  run(op: string, args?: { target?: string; text?: string }): string;
}
const run = (op: string, args = {}) => JSON.parse((window as unknown as { __ppBrowser: Driver }).__ppBrowser.run(op, args)) as { ok: boolean; text: string };
const settled = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 20));
  Element.prototype.scrollIntoView = () => {};
  document.body.innerHTML = "";
  // As in the app: set up once in a page, before anything the page does.
  (0, eval)(DRIVER);
});

describe("the browser window's script", () => {
  it("never reads or fills a password, also once the page shows it as text", async () => {
    document.body.innerHTML = `<input id="who" value="me"><input id="p" type="password" value="hunter2">`;
    await settled();
    const field = document.getElementById("p") as HTMLInputElement;
    field.type = "text";
    await settled();
    const seen = run("snapshot");
    expect(seen.text).toContain('holds "me"');
    expect(seen.text).not.toContain("hunter2");
    const typed = run("type", { target: "#p", text: "x" });
    expect(typed.ok).toBe(false);
    expect(field.value).toBe("hunter2");
    expect(run("type", { target: "#who", text: "you" }).ok).toBe(true);
  });

  it("knows the other fields that take a secret by what they say they are", () => {
    document.body.innerHTML = `
      <input id="a" autocomplete="one-time-code" value="s-1"><input id="b" name="user_password" value="s-2">
      <input id="c" autocomplete="cc-number" value="s-3"><input id="d" name="passport_country" value="fine">`;
    const seen = run("snapshot").text;
    expect(seen).not.toMatch(/s-[123]/);
    expect(seen).toContain('holds "fine"');
    for (const id of ["a", "b", "c"]) expect(run("type", { target: `#${id}`, text: "x" }).ok).toBe(false);
  });

  it("cannot be replaced by the page", () => {
    expect(() => Object.defineProperty(window, "__ppBrowser", { value: {} })).toThrow();
  });
});
