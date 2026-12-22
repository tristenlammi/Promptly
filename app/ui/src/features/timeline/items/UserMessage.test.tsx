import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui";
import type { Item } from "@/protocol";
import { setupMockEngine } from "@/test/mockEngine";
import { clearAttachments } from "./attachments";
import { UserMessage } from "./UserMessage";

// A 1x1 picture.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let env: Awaited<ReturnType<typeof setupMockEngine>>;
beforeEach(async () => {
  env = await setupMockEngine();
  clearAttachments();
});
afterEach(() => env.stop());

function message(threadId: string, paths: string[]): Item {
  return {
    id: `i-${paths.join("-")}`,
    thread_id: threadId,
    turn_id: "turn-x",
    seq: 1,
    status: "completed",
    created_at: 0,
    completed_at: 0,
    parent_id: null,
    kind: { type: "user_message", parts: [{ type: "text", text: "Look at this" }, ...paths.map((path) => ({ type: "image" as const, path, mime: "image/png" }))] },
  };
}

const show = (item: Item) =>
  render(
    <TooltipProvider>
      <UserMessage item={item} />
    </TooltipProvider>,
  );

describe("attached pictures", () => {
  it("shows a thumbnail read through turns.read_attachment, and the larger picture on a click", async () => {
    const thread = (await env.engine.call("threads.list", { project_id: null, include_archived: false })).threads[0]!;
    const { path } = await env.engine.call("turns.attach", { thread_id: thread.id, name: "shot.png", mime: "image/png", data_base64: PNG });
    const spy = vi.spyOn(env.engine, "call");
    const user = userEvent.setup();
    show(message(thread.id, [path]));
    const thumb = await screen.findByAltText(/shot\.png/);
    expect(thumb.getAttribute("src")).toBe(`data:image/png;base64,${PNG}`);
    expect(spy.mock.calls.find((c) => c[0] === "turns.read_attachment")?.[1]).toEqual({ thread_id: thread.id, path });
    await user.click(screen.getByRole("button", { name: /shot\.png.*larger/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByAltText(/shot\.png/)).toBeInTheDocument();
  });

  it("asks once per picture for the session, even when it is drawn again", async () => {
    const thread = (await env.engine.call("threads.list", { project_id: null, include_archived: false })).threads[0]!;
    const { path } = await env.engine.call("turns.attach", { thread_id: thread.id, name: "shot.png", mime: "image/png", data_base64: PNG });
    const spy = vi.spyOn(env.engine, "call");
    const first = show(message(thread.id, [path]));
    await screen.findByAltText(/shot\.png/);
    first.unmount();
    show(message(thread.id, [path]));
    await screen.findByAltText(/shot\.png/);
    expect(spy.mock.calls.filter((c) => c[0] === "turns.read_attachment")).toHaveLength(1);
  });

  it("keeps a plain tile with the name when the picture cannot be read", async () => {
    const thread = (await env.engine.call("threads.list", { project_id: null, include_archived: false })).threads[0]!;
    show(message(thread.id, ["/somewhere/else/gone.png"]));
    const tile = await screen.findByRole("button", { name: /gone\.png \(could not be shown\)/ });
    expect(tile).toBeDisabled();
    expect(screen.queryByRole("img", { name: "gone.png" })).toBeNull();
    await waitFor(() => expect(screen.getByText("gone.png")).toBeInTheDocument());
  });

  it("does not show something that is not a picture", async () => {
    const thread = (await env.engine.call("threads.list", { project_id: null, include_archived: false })).threads[0]!;
    const { path } = await env.engine.call("turns.attach", { thread_id: thread.id, name: "notes.txt", mime: "text/plain", data_base64: PNG });
    show(message(thread.id, [path]));
    await screen.findByRole("button", { name: /notes\.txt \(could not be shown\)/ });
  });
});

describe("attached documents", () => {
  it("shows each one by the name it was attached under", () => {
    const item = message("t-x", []);
    if (item.kind.type === "user_message") item.kind.parts.push({ type: "file", path: "/data/attachments/t-x/abc-spec.pdf", name: "billing spec.pdf" });
    show(item);
    expect(screen.getByText("billing spec.pdf")).toBeInTheDocument();
    expect(screen.getByTitle("Attached file: billing spec.pdf")).toBeInTheDocument();
  });
});

describe("an element picked in the preview", () => {
  it("is told apart from what the person wrote, alone or after it in the same text", async () => {
    const { messagePieces } = await import("./UserMessage");
    const block = "[Element picked in the preview of the running app: http://localhost:5173/]\nSelector: button.remove\nText: Remove";
    expect(messagePieces([{ type: "text", text: "make it red" }, { type: "text", text: block }])).toEqual([
      { picked: false, text: "make it red" },
      { picked: true, text: block },
    ]);
    expect(messagePieces([{ type: "text", text: `make it red\n${block}\n${block}` }])).toEqual([
      { picked: false, text: "make it red" },
      { picked: true, text: block },
      { picked: true, text: block },
    ]);
    expect(messagePieces([{ type: "text", text: "plain" }])).toEqual([{ picked: false, text: "plain" }]);
  });
});

describe("terminal output sent with a message", () => {
  it("is told apart from what the person wrote and from a picked element", async () => {
    const { messagePieces } = await import("./UserMessage");
    const term = '[Terminal output from the "dev" tab of the person\'s terminal]\n$ npm test\n1 failing';
    const picked = "[Element picked in the preview of the running app: http://localhost:5173/]\nSelector: button";
    expect(messagePieces([{ type: "text", text: `why?\n${term}\n${picked}` }])).toEqual([
      { picked: false, text: "why?" },
      { picked: true, text: term },
      { picked: true, text: picked },
    ]);
  });
});
