// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";

const app = vi.hoisted(() => ({ info: null as { version: string; os: string } | null }));
vi.mock("@/lib/desktop", () => ({ desktopInfo: async () => app.info }));

import { GetPromptly, MAC, setupName, WINDOWS } from "./GetPromptly";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALL = { [WINDOWS]: { version: "0.2.0", size_bytes: 8_461_648 }, [MAC]: { version: "0.3.0", size_bytes: 11_000_000 }, "Promptly.json": { version: "1.9.0", size_bytes: 148_506_129 } };
const AGENTS = {
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  linux: "Mozilla/5.0 (X11; Linux x86_64)",
  android: "Mozilla/5.0 (Linux; Android 16)",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
};

let host: HTMLElement;
let root: Root;
let go: (to: string) => void;
function Go() {
  go = useNavigate();
  return null;
}
async function open(files: Record<string, object> = ALL, agent = AGENTS.windows) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
  // A server without a file answers with a page of its own.
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify(files[url.split("/").pop()!]) ?? "<!doctype html>")));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <Go />
          <GetPromptly kinds={["workout"]} install={() => {}} busy={false} standalone={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
}
const close = () => {
  act(() => root.unmount());
  host.remove();
};
const row = (id: string) => host.querySelector(`[data-testid="install-${id}"]`);

afterEach(() => {
  close();
  app.info = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("every device sees the same list, whatever it is itself", async () => {
  await open(ALL, AGENTS.windows);
  const first = host.innerHTML;
  expect([...host.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Windows", "Mac", "Android", "iPhone and iPad", "Any other computer"]);
  for (const agent of [AGENTS.mac, AGENTS.linux, AGENTS.android, AGENTS.iphone]) {
    close();
    await open(ALL, agent);
    expect(host.innerHTML).toBe(first);
  }
});

test("each download is this server's, under the app's own name, and shows what to do next", async () => {
  await open();
  const windows = row("windows")!.querySelector("a")!;
  expect(windows.getAttribute("href")).toBe("/downloads/PromptlyProjects-Setup.exe");
  expect(windows.getAttribute("download")).toBe(setupName(window.location));
  expect(row("windows")!.textContent).toContain("Version 0.2.0, 8.1 MB");
  const mac = row("mac")!.querySelector("a")!;
  expect(mac.getAttribute("href")).toBe("/downloads/Promptly.dmg");
  expect(row("mac")!.textContent).not.toContain("Open Anyway");
  mac.addEventListener("click", (e) => e.preventDefault());
  act(() => mac.click());
  expect(row("mac")!.textContent).toContain("Open Anyway");
  expect(row("android")!.querySelector("a")!.getAttribute("href")).toBe("/downloads/Promptly.apk");
  expect(row("android")!.textContent).toContain("142 MB");
});

test("the installer's name says which Promptly it's from", () => {
  const name = (href: string) => setupName(new URL(href));
  expect(name("https://home.example.org/apps/install")).toBe("Promptly-Setup (home.example.org).exe");
  expect(name("https://home.example.org:8443/")).toBe("Promptly-Setup (home.example.org_8443).exe");
  // The app takes no unsafe address from a name, so there's none to put in it.
  for (const plain of ["http://localhost:8091/", "https://[::1]:8443/"]) expect(name(plain)).toBe("Promptly-Setup.exe");
});

test("a server without a download doesn't offer it", async () => {
  await open({ "Promptly.json": ALL["Promptly.json"] });
  expect(row("windows")).toBeNull();
  expect(row("mac")).toBeNull();
  expect(row("android")).not.toBeNull();
});

test("the app someone is in says so, and only that one", async () => {
  app.info = { version: "0.4.0", os: "macos" };
  await open();
  expect(row("mac")!.textContent).toContain("You're using it right now");
  expect(row("windows")!.textContent).not.toContain("You're using it right now");
  close();
  app.info = { version: "0.4.0", os: "windows" };
  await open();
  expect(row("windows")!.textContent).toContain("You're using it right now");
  expect(row("mac")!.textContent).not.toContain("You're using it right now");
});

test("a link to one of them opens its steps, also from the page itself", async () => {
  await open();
  expect(row("iphone")!.textContent).not.toContain("Add to Home Screen");
  act(() => go("#iphone"));
  expect(row("iphone")!.textContent).toContain("Add to Home Screen");
  expect(row("mac")!.textContent).not.toContain("Open Anyway");
});

test("the Mac download is the file its description names", () => {
  const said = JSON.parse(readFileSync(`public/downloads/${MAC}`, "utf8")) as { file: string; size_bytes: number; sha256: string };
  const dmg = readFileSync(`public/downloads/${said.file}`);
  expect(said.file).toBe("Promptly.dmg");
  expect(dmg.length).toBe(said.size_bytes);
  expect(createHash("sha256").update(dmg).digest("hex")).toBe(said.sha256);
});
