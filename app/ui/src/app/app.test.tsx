import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupMockEngine } from "@/test/mockEngine";
import { App } from "./App";
import { parseHash, href } from "./router";

let env: Awaited<ReturnType<typeof setupMockEngine>> | null = null;
afterEach(() => {
  env?.stop();
  env = null;
  window.location.hash = "";
});

describe("router", () => {
  it("round-trips routes", () => {
    for (const r of [
      { name: "home" },
      { name: "project", projectId: "p 1" },
      { name: "thread", threadId: "t1" },
      { name: "settings", section: "keys" },
      { name: "dev-components" },
    ] as const) {
      expect(parseHash(href(r))).toEqual(r);
    }
  });
});

describe("the app against the mock engine", () => {
  beforeEach(async () => {
    env = await setupMockEngine();
  });

  it("goes from home to the last project, and opens a thread with its timeline", async () => {
    render(<App />);
    // The last project opens on its Main chat.
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/[pt]\//));
    // The whole frame renders here: on a busy machine that is more than findBy's one second.
    expect(await screen.findByRole("navigation", { name: "Projects and threads" }, { timeout: 10_000 })).toBeInTheDocument();
    act(() => {
      window.location.hash = "#/t/t-showcase";
    });
    expect(await screen.findAllByText(/Approve for this thread/, undefined, { timeout: 10_000 })).not.toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Message" })).toBeInTheDocument();
  }, 30_000);

  it("sends a message from the composer and shows the reply", async () => {
    const user = userEvent.setup();
    render(<App />);
    act(() => {
      window.location.hash = "#/t/t-pagination";
    });
    const box = await screen.findByRole("textbox", { name: "Message" });
    // t-pagination is running at start; wait for it to finish so this message isn't queued.
    await waitFor(() => expect(env!.engine.data.threads.get("t-pagination")?.running).toBeFalsy(), { timeout: 5000 });
    // Not user.type: in jsdom every element is at (0,0), so the panel separators take the click.
    act(() => box.focus());
    await user.keyboard("Say hello{Enter}");
    expect(await screen.findByText("Say hello")).toBeInTheDocument();
  });

  it("shows a banner while the engine is unreachable", async () => {
    render(<App />);
    await screen.findByRole("navigation", { name: "Projects and threads" });
    act(() => env!.engine.simulateDisconnect());
    expect(await screen.findByText(/stopped answering/)).toBeInTheDocument();
    act(() => env!.engine.simulateReconnect());
    await waitFor(() => expect(screen.queryByText(/stopped answering/)).toBeNull());
  });

  it("shows the welcome when there is no project", async () => {
    env!.stop();
    env = await setupMockEngine({ seed: false });
    render(<App />);
    expect(await screen.findByText("Welcome")).toBeInTheDocument();
  });
});
