import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui";
import { SHOWCASE_THREAD_ID } from "@/lib/engine/mock";
import { dispatchKey } from "@/lib/keys";
import type { Item } from "@/protocol";
import { useThreadDetailStore } from "@/stores";
import { setupMockEngine } from "@/test/mockEngine";
import { Timeline } from "../index";
import { fileKey, getExpanded, resetCollapse } from "../model/collapse";
import { buildRows, exploreKey } from "../model/rows";
import { rangesIn } from "./highlight";
import { findHits, itemText, keysToOpen } from "./search";
import { openFind, resetFind } from "./store";

function item(id: string, kind: Item["kind"], parent: string | null = null, turn = "t1"): Item {
  return { id, thread_id: "th", turn_id: turn, seq: 0, status: "completed", created_at: 0, completed_at: 1, parent_id: parent, kind };
}

function thread(list: Item[]) {
  const items = Object.fromEntries(list.map((i) => [i.id, i]));
  const itemIds = list.map((i) => i.id);
  const rootIds = list.filter((i) => !i.parent_id).map((i) => i.id);
  const rows = buildRows({ rootIds, itemIds, items, turnIds: [...new Set(list.map((i) => i.turn_id))] });
  return { rows, itemIds, items };
}

describe("finding in a thread's data", () => {
  const list = [
    item("u1", { type: "user_message", parts: [{ type: "text", text: "Fix the Invoice total" }, { type: "file", path: "/d/1-spec.pdf", name: "billing-spec.pdf" }] }),
    item("c1", { type: "command", command: "npm test", cwd: null, output: "FAIL invoice.test.js", exit_code: 1, duration_ms: 10 }),
    item("s1", { type: "sub_agent", name: "Explore", prompt: "look around", summary: null, model: null }),
    item("s1c", { type: "command", command: "rg invoice", cwd: null, output: "", exit_code: 0, duration_ms: 1 }, "s1"),
    item("r1", { type: "file_read", paths: ["src/a.ts"] }),
    item("r2", { type: "file_read", paths: ["src/invoice.ts"] }),
    item("f1", {
      type: "file_change",
      changes: [
        { path: "src/cart.ts", change: "modified", added: 1, removed: 0, binary: false, patch: "+ const invoiceTotal = 1;" },
        { path: "src/other.ts", change: "modified", added: 1, removed: 0, binary: false, patch: "+ nothing" },
      ],
    }),
    item("a1", { type: "assistant_message", text: "Done." }),
  ];

  it("reads every kind of item as text", () => {
    expect(itemText(list[0]!)).toContain("billing-spec.pdf");
    expect(itemText(list[1]!)).toContain("FAIL invoice.test.js");
    expect(itemText(list[6]!)).toContain("invoiceTotal");
  });

  it("finds rows whatever the capitals, top to bottom, and nothing for a blank query", () => {
    const t = thread(list);
    const hits = findHits({ ...t, query: "INVOICE" });
    expect(hits.map((h) => h.itemIds)).toEqual([["u1"], ["c1"], ["s1c"], ["r2"], ["f1"]]);
    expect(hits.map((h) => h.rowIndex)).toEqual([...hits.map((h) => h.rowIndex)].sort((a, b) => a - b));
    expect(findHits({ ...t, query: "   " })).toEqual([]);
    expect(findHits({ ...t, query: "no such words" })).toEqual([]);
  });

  it("puts a helper agent's step in the helper's row, and a read in its explore group", () => {
    const t = thread(list);
    const hits = findHits({ ...t, query: "invoice" });
    const helper = hits.find((h) => h.itemIds.includes("s1c"))!;
    expect(t.rows[helper.rowIndex]).toMatchObject({ type: "item", itemId: "s1" });
    const read = hits.find((h) => h.itemIds.includes("r2"))!;
    expect(t.rows[read.rowIndex]).toMatchObject({ type: "explore" });
  });

  it("says what must be opened for the words to be on the page", () => {
    const t = thread(list);
    const hits = findHits({ ...t, query: "invoice" });
    const keyOf = { explore: exploreKey, file: fileKey };
    expect(keysToOpen(hits.find((h) => h.itemIds.includes("s1c"))!, "invoice", t.rows, t.items, keyOf).sort()).toEqual(["s1", "s1c"]);
    expect(keysToOpen(hits.find((h) => h.itemIds.includes("r2"))!, "invoice", t.rows, t.items, keyOf)).toContain(exploreKey("r1"));
    const change = keysToOpen(hits.find((h) => h.itemIds.includes("f1"))!, "invoice", t.rows, t.items, keyOf);
    expect(change).toContain(fileKey("f1", "src/cart.ts"));
    expect(change).not.toContain(fileKey("f1", "src/other.ts"));
  });
});

describe("marking the words on the page", () => {
  it("finds each place in the drawn text, across elements", () => {
    const el = document.createElement("div");
    el.innerHTML = "<p>An <b>Invoice</b> and an invoice.</p><code>invoiceTotal</code>";
    document.body.appendChild(el);
    const found = rangesIn(el, "invoice");
    expect(found.map((r) => r.toString())).toEqual(["Invoice", "invoice", "invoice"]);
    expect(rangesIn(el, "invoice", 2)).toHaveLength(2);
    expect(rangesIn(el, " ")).toEqual([]);
    el.remove();
  });
});

describe("the find bar in a thread", () => {
  const sizes = {
    clientHeight: Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight"),
    clientWidth: Object.getOwnPropertyDescriptor(Element.prototype, "clientWidth"),
  };
  beforeAll(() => {
    Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 20_000 });
    Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => 800 });
  });
  afterAll(() => {
    if (sizes.clientHeight) Object.defineProperty(Element.prototype, "clientHeight", sizes.clientHeight);
    if (sizes.clientWidth) Object.defineProperty(Element.prototype, "clientWidth", sizes.clientWidth);
  });

  let env: Awaited<ReturnType<typeof setupMockEngine>>;
  beforeEach(async () => {
    env = await setupMockEngine();
    resetCollapse();
    resetFind();
  });
  afterEach(() => env.stop());

  async function show() {
    render(
      <TooltipProvider>
        <div style={{ height: 800 }} data-thread-main>
          <Timeline threadId={SHOWCASE_THREAD_ID} />
        </div>
      </TooltipProvider>,
    );
    await screen.findByText(/Can you get me oriented/);
  }

  const press = (init: KeyboardEventInit) => {
    const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    document.body.dispatchEvent(e);
    return dispatchKey(e);
  };

  it("opens with Ctrl+F, counts the hits, steps through them and wraps round", async () => {
    const user = userEvent.setup();
    await show();
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
    expect(press({ key: "f", ctrlKey: true })).toBe(true);
    const box = await screen.findByRole("textbox", { name: "Find in this thread" });
    await waitFor(() => expect(box).toHaveFocus());

    await user.type(box, "the");
    const data = useThreadDetailStore.getState().details[SHOWCASE_THREAD_ID]!.data!;
    const expected = Object.values(data.items).filter((i) => i && itemText(i).toLowerCase().includes("the")).length;
    expect(expected).toBeGreaterThan(2);
    const status = within(screen.getByRole("search")).getByRole("status");
    const total = Number(/of (\d+)/.exec(status.textContent ?? "")?.[1]);
    expect(total).toBeGreaterThan(1);
    expect(total).toBeLessThanOrEqual(expected);
    expect(status).toHaveTextContent(`1 of ${total}`);

    await user.keyboard("{Enter}");
    expect(status).toHaveTextContent(`2 of ${total}`);
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(status).toHaveTextContent(`${total} of ${total}`);
    expect(document.querySelectorAll(".pp-find-row")).toHaveLength(1);
  });

  it("says when nothing is found, and Escape closes the bar without reaching the app", async () => {
    const user = userEvent.setup();
    await show();
    openFind(SHOWCASE_THREAD_ID);
    const box = await screen.findByRole("textbox", { name: "Find in this thread" });
    await user.type(box, "zzzz-not-in-here");
    expect(within(screen.getByRole("search")).getByRole("status")).toHaveTextContent("Not found");
    expect(screen.getByRole("button", { name: "Next (Enter)" })).toBeDisabled();

    let reached = false;
    const spy = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) reached = true;
    };
    window.addEventListener("keydown", spy);
    await user.keyboard("{Escape}");
    window.removeEventListener("keydown", spy);
    expect(reached).toBe(false);
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
  });

  it("opens what folds a hit away", async () => {
    const user = userEvent.setup();
    await show();
    const data = useThreadDetailStore.getState().details[SHOWCASE_THREAD_ID]!.data!;
    const cmd = Object.values(data.items).find((i) => i?.kind.type === "command" && i.kind.output.length > 20 && getExpanded(i.id) === undefined);
    expect(cmd).toBeTruthy();
    const out = cmd!.kind.type === "command" ? cmd!.kind.output : "";
    // A run of the output that is in no other item.
    const words = out.split("\n").map((l) => l.trim()).find((l) => l.length > 12 && Object.values(data.items).filter((i) => i && itemText(i).includes(l)).length === 1);
    expect(words).toBeTruthy();
    openFind(SHOWCASE_THREAD_ID);
    const box = await screen.findByRole("textbox", { name: "Find in this thread" });
    await user.click(box);
    await user.paste(words!);
    await waitFor(() => expect(getExpanded(cmd!.id)).toBe(true));
    expect(within(screen.getByRole("search")).getByRole("status")).toHaveTextContent("1 of 1");
  });
});
