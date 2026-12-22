import { afterEach, describe, expect, it } from "vitest";
import type { Thread } from "@/protocol";
import { useThreadsStore } from "@/stores";
import { keyIsFor } from "./shortcuts";

afterEach(() => {
  document.body.innerHTML = "";
  useThreadsStore.setState({ byId: {}, lists: {} });
});

describe("whose request a key is for", () => {
  it("never crosses between a thread and its side chat", () => {
    useThreadsStore.setState({
      byId: { main: { id: "main", side_of: null } as Thread, side: { id: "side", side_of: "main" } as Thread },
      lists: {},
    });
    document.body.innerHTML =
      '<div data-thread-main><textarea id="m"></textarea></div><div data-thread-side><textarea id="s"></textarea></div><input id="else" />';
    const focus = (id: string) => document.getElementById(id)!.focus();

    focus("m");
    expect(keyIsFor("main")).toBe(true);
    expect(keyIsFor("side")).toBe(false);
    focus("s");
    expect(keyIsFor("main")).toBe(false);
    expect(keyIsFor("side")).toBe(true);
    // Anywhere else, the key is the thread's.
    focus("else");
    expect(keyIsFor("main")).toBe(true);
    expect(keyIsFor("side")).toBe(false);
  });
});
