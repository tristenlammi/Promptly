// @vitest-environment jsdom
// The web page's half of the switch in Promptly for Android.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const computers = vi.hoisted(() => ({ list: [] as object[] }));
vi.mock("./computers", async (real) => ({ ...(await real<object>()), useOpenComputers: () => ({ computers: computers.list, known: true }) }));
vi.mock("@/lib/appLaunch", () => ({ launchedAppKey: () => launched.key }));
const launched = vi.hoisted(() => ({ key: "promptly" as string | null }));
const handoff = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/rtc/voice/androidApp", () => ({ openHandoff: (u: string) => void handoff.urls.push(u) }));

import { hasPhoneBrowser, setSwitchOn, useSides } from "./phoneBrowser";
import { PhoneSides } from "./PhoneSides";
import { SidebarSides } from "./SidesSwitch";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
let at = "";

function App() {
  useSides();
  const l = useLocation();
  at = l.pathname + l.search + l.hash;
  return (
    <>
      <nav>
        <SidebarSides />
      </nav>
      <main>
        <PhoneSides />
      </main>
    </>
  );
}
function open(path: string) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>));
}
const names = (where: string) => [...host.querySelectorAll(`${where} button`)].map((b) => b.textContent);
const press = (name: string) => act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === name)?.click());

beforeEach(() => {
  vi.stubGlobal("navigator", { ...navigator, userAgent: "Mozilla/5.0 (Linux; Android 16)" });
  localStorage.setItem("promptly.android.browser", "1");
  launched.key = "promptly";
  computers.list = [];
  handoff.urls = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

test("Promptly and Browser on top, Projects only for people who have it", () => {
  open("/chat");
  expect(names("main")).toEqual(["Promptly", "Browser"]);
  expect(names("nav")).toEqual([]);
  act(() => root.unmount());
  computers.list = [{}];
  open("/chat");
  expect(names("main")).toEqual(["Promptly", "Projects", "Browser"]);
});

test("nothing of it outside the app, in another app's window, or before the app can do it", () => {
  launched.key = "notes";
  open("/chat");
  expect(names("main")).toEqual([]);
  launched.key = "promptly";
  localStorage.clear();
  expect(hasPhoneBrowser()).toBe(false);
  localStorage.setItem("promptly.android.browser", "1");
  expect(hasPhoneBrowser()).toBe(true);
  vi.stubGlobal("navigator", { ...navigator, userAgent: "Mozilla/5.0 (Windows NT 10.0)" });
  expect(hasPhoneBrowser()).toBe(false);
});

test("pages that fill the phone have it in the menu", () => {
  open("/rooms/abc");
  expect(names("main")).toEqual([]);
  expect(names("nav")).toEqual(["Promptly", "Browser"]);
});

test("it can be turned off, and is gone at once", () => {
  open("/chat");
  act(() => setSwitchOn(false));
  expect(names("")).toEqual([]);
  act(() => setSwitchOn(true));
  expect(names("main")).toEqual(["Promptly", "Browser"]);
});

test("the browser hears which side was showing and where", () => {
  open("/chat/7?x=1");
  press("Browser");
  expect(handoff.urls).toHaveLength(1);
  const u = handoff.urls[0];
  expect(u).toMatch(/^intent:\/\/browser\?.*#Intent;scheme=promptly;package=org\.promptly\.app;end$/);
  expect(Object.fromEntries(new URLSearchParams(u.slice(u.indexOf("?") + 1, u.indexOf("#"))))).toMatchObject({ side: "promptly", projects: "0" });
});

test("it proves it is Promptly's own page with the key the app opened it with, or says none", () => {
  const said = () => new URLSearchParams(handoff.urls.at(-1)?.split(/[?#]/)[1]).get("key");
  open("/chat");
  press("Browser");
  expect(said()).toBeNull();
  sessionStorage.setItem("promptly.maps.phoneKey", "k".repeat(43));
  press("Browser");
  expect(said()).toBe("k".repeat(43));
  sessionStorage.clear();
});

test("coming back from the browser goes to the side that was asked for, and leaves nothing in the address", () => {
  computers.list = [{}];
  open("/chat/7?x=1#side=projects");
  expect(at).toBe("/projects");
  act(() => root.unmount());
  open("/notes/3#side=promptly");
  expect(at).toBe("/notes/3");
});
