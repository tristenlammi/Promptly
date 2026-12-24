// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

const app = vi.hoisted(() => ({ info: null as { version: string } | null }));
vi.mock("@/lib/desktop", () => ({ desktopInfo: async () => app.info }));

import { setupName, useWindowsApp, WindowsAppCard } from "./WindowsAppCard";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Page() {
  const app = useWindowsApp();
  return app ? <WindowsAppCard app={app} /> : null;
}

let host: HTMLElement;
let root: Root;
async function open(answer: Response, agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)") {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  vi.stubGlobal("fetch", vi.fn(async () => answer));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Page />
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
  vi.restoreAllMocks();
});

test("the button downloads this server's installer, under the app's name", async () => {
  await open(ready());
  const link = host.querySelector("a");
  expect(link?.getAttribute("href")).toBe("/downloads/PromptlyProjects-Setup.exe");
  expect(link?.getAttribute("download")).toBe(setupName(window.location));
  expect(link?.textContent).toContain("Download (8.1 MB)");
  expect(host.textContent).toContain("Version 0.2.0");
});

test("the installer's name says which Promptly it's from", () => {
  const name = (href: string) => setupName(new URL(href));
  expect(name("https://home.example.org/apps/install")).toBe("Promptly-Setup (home.example.org).exe");
  expect(name("https://home.example.org:8443/")).toBe("Promptly-Setup (home.example.org_8443).exe");
  // The app takes no unsafe address from a name, so there's none to put in it.
  for (const plain of ["http://localhost:8091/", "https://[::1]:8443/"]) expect(name(plain)).toBe("Promptly-Setup.exe");
});

test("a server without the installer offers nothing, nor does one on another system", async () => {
  await open(new Response("<!doctype html>"));
  expect(host.textContent).toBe("");
  act(() => root.unmount());
  await open(ready(), "Mozilla/5.0 (X11; Linux x86_64)");
  expect(host.textContent).toBe("");
});

test("inside the app it says so, and offers no download", async () => {
  app.info = { version: "0.4.0" };
  await open(ready());
  expect(host.textContent).toContain("You're using it right now");
  expect(host.querySelector("a")).toBeNull();
});
