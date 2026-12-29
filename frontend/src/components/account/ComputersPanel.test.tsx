// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { computerModelsApi } from "@/api/computerModels";

import { ComputersPanel } from "./ComputersPanel";

vi.mock("@/api/computerModels", () => ({ computerModelsApi: { mine: vi.fn(), look: vi.fn(), answer: vi.fn(), remove: vi.fn() } }));
const api = vi.mocked(computerModelsApi);

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 30)));

async function show(at: string) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[at]}>
          <ComputersPanel />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
  await settle();
}

async function press(name: string) {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!button) throw new Error(`There is no button "${name}".`);
  act(() => button.click());
  await settle();
}

beforeEach(() => {
  api.mine.mockResolvedValue({ available: true, computers: [] });
  api.look.mockResolvedValue({ name: "STUDY-PC", platform: "windows" });
  api.answer.mockResolvedValue();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test("opened by the app, it names the computer and its code and waits for a yes", async () => {
  await show("/settings/projects?computer=ABCD-EFGH");
  expect(host.textContent).toContain("Allow STUDY-PC to answer your chats?");
  expect(host.textContent).toContain("ABCD-EFGH");
  expect(api.answer).not.toHaveBeenCalled();
  await press("Allow");
  expect(api.answer).toHaveBeenCalledWith("ABCD-EFGH", true);
  expect(host.textContent).not.toContain("ABCD-EFGH");
});

test("no says no", async () => {
  await show("/settings/projects?computer=ABCD-EFGH");
  await press("Don't allow");
  expect(api.answer).toHaveBeenCalledWith("ABCD-EFGH", false);
});

test("lists the computers and what they offer", async () => {
  api.mine.mockResolvedValue({
    available: true,
    computers: [{ id: "1", name: "STUDY-PC", platform: "windows", online: true, last_seen_at: null, agents: [{ name: "Claude Code", models: 3 }] }],
  });
  await show("/settings/projects");
  expect(host.textContent).toContain("Connected: Claude Code");
});

test("says so where an admin has it off", async () => {
  api.mine.mockResolvedValue({ available: false, computers: [] });
  await show("/settings/projects");
  expect(host.textContent).toContain("Not on this server");
  expect(host.querySelector("input")).toBeNull();
});
