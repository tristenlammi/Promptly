import { beforeEach, expect, it, vi } from "vitest";
import { onPluginsAsked } from "./asked";

const answered = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ now: null as null | { web?: ReturnType<typeof vi.fn> } }));
vi.mock("@/features/preview/agent", () => ({ answerPreview: answered }));
vi.mock("@/lib/shell", () => ({ getShell: () => shell.now, shellError: (e: unknown) => String(e) }));

const asked = { request_id: "r1", tool: "use_item", args: { action: "log" }, allowed: false };
beforeEach(() => answered.mockClear());

it("has the app's Promptly page do it, and gives back what the server said as it was", async () => {
  const web = vi.fn().mockResolvedValue({ ask: { title: "Log soup?", text: "" } });
  shell.now = { web };
  await onPluginsAsked(asked);
  expect(web).toHaveBeenCalledWith("keep", { call: { kind: "apps", tool: "use_item", args: { action: "log" }, allowed: false } });
  expect(answered).toHaveBeenCalledWith("r1", true, '{"ask":{"title":"Log soup?","text":""}}');
});

it("says why it couldn't", async () => {
  shell.now = { web: vi.fn().mockRejectedValue("The app isn't connected to a Promptly server.") };
  await onPluginsAsked(asked);
  expect(answered).toHaveBeenCalledWith("r1", false, "The app isn't connected to a Promptly server.");
});

it("leaves it to the desktop app when it is only a page in a browser", async () => {
  for (const s of [null, {}]) {
    shell.now = s;
    await onPluginsAsked(asked);
  }
  expect(answered).not.toHaveBeenCalled();
});
