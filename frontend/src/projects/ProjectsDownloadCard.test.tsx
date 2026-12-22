// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const app = vi.hoisted(() => ({ info: null as { projects: boolean } | null }));
vi.mock("@/lib/desktop", () => ({ desktopInfo: async () => app.info }));

import { ProjectsDownloadCard } from "./ProjectsDownloadCard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
async function open(answer: Response) {
  vi.stubGlobal("fetch", vi.fn(async () => answer));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectsDownloadCard />
      </QueryClientProvider>,
    );
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
}
const ready = () => new Response(JSON.stringify({ version: "0.2.0", size_bytes: 8_461_648 }));

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  app.info = null;
  vi.unstubAllGlobals();
});

test("the button downloads this server's installer", async () => {
  await open(ready());
  const link = host.querySelector("a");
  expect(link?.getAttribute("href")).toBe("/downloads/PromptlyProjects-Setup.exe");
  expect(link?.hasAttribute("download")).toBe(true);
  expect(link?.textContent).toContain("Install Promptly Projects (8.1 MB)");
  expect(host.textContent).toContain("Version 0.2.0");
});

test("a server without the installer shows nothing", async () => {
  await open(new Response("", { status: 404 }));
  expect(host.textContent).toBe("");
});

test("nor does the page inside Promptly Projects itself", async () => {
  app.info = { projects: true };
  await open(ready());
  expect(host.textContent).toBe("");
});
