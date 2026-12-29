// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { AsleepComputer, OpenComputer } from "@/api/computerModels";
import { useAuthStore } from "@/store/authStore";

const list = vi.hoisted(() => ({ computers: [] as OpenComputer[], asleep: [] as AsleepComputer[] }));
vi.mock("./computers", async (real) => ({ ...(await real<object>()), useOpenComputers: () => ({ ...list, known: true }) }));
vi.mock("./device", async (real) => ({ ...(await real<object>()), canHoldKey: () => true }));

const app = vi.hoisted(() => ({ own: false }));
vi.mock("@/lib/appLaunch", async (real) => ({ ...(await real<object>()), isOwnAppWindow: (k: string) => app.own && k === "projects" }));
vi.mock("@/rtc/voice/androidApp", async (real) => ({ ...(await real<object>()), projectsIsItsOwnApp: () => app.own }));

/** Each connection that is made, for the test to say what comes of it. */
const made = vi.hoisted(() => [] as { ways: import("./connection").Ways; stand: import("./connection").Stand; said: { id: number; method: string }[]; answers: unknown[]; to(s: import("./connection").Stand): void }[]);
vi.mock("./connection", async (real) => ({
  ...(await real<object>()),
  Connection: class {
    stand: import("./connection").Stand = { is: "connecting" };
    said: { id: number; method: string }[] = [];
    answers: unknown[] = [];
    constructor(readonly ways: import("./connection").Ways) {
      made.push(this);
    }
    to(s: import("./connection").Stand) {
      this.stand = s;
      this.ways.stand(s);
    }
    say(text: string) {
      this.said.push(JSON.parse(text) as { id: number; method: string });
    }
    look() {}
    check() {}
    onlyList() {}
    answer(...a: unknown[]) {
      this.answers.push(a);
      return Promise.resolve();
    }
    end() {
      this.stand = { is: "closed", why: "ended" };
    }
  },
}));

import { ProjectsHost } from "./ProjectsHost";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const desk = { id: "c1", name: "DESK", page: "/api/computer-models/ui/a/b1/away.html" };
const other = { id: "c2", name: "OTHER", page: "/api/computer-models/ui/c/b1/away.html" };
const project = (id: string, name: string) => ({ id, name, exists: true, last_opened_at: 1, setup: { main_thread: `${id}-main` } });
const thread = (id: string, of: string, over = {}) => ({ id, project_id: of, title: "Main", status: "idle", updated_at: Date.now(), archived: false, unread: false, ...over });
let host: HTMLElement;
let root: Root;
let at = "";
const frame = () => host.querySelector("iframe");
const text = () => host.textContent ?? "";
const button = (name: string | RegExp) => [...document.querySelectorAll("button")].find((b) => (typeof name === "string" ? b.textContent === name || b.getAttribute("aria-label") === name : name.test(b.textContent ?? "")));
const press = (name: string | RegExp) => act(() => button(name)?.click());
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r))));

function Where() {
  const { pathname, search } = useLocation();
  at = pathname + search;
  return null;
}

function open(path = "/projects") {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <ProjectsHost />
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const opened = (...ids: string[]) => localStorage.setItem("promptly.projects.known.u1", JSON.stringify({ opened: ids, vouches: [], list: {} }));
const lineTo = (id: string) => made.filter((m) => m.ways.computer === id && m.stand.is !== "closed").at(-1) as (typeof made)[number];

/** The computer lets the list in, and says what it has. */
async function says(id: string, projects: unknown[], threads: unknown[]) {
  const line = lineTo(id);
  act(() => line.to({ is: "open" }));
  const result: Record<string, unknown> = { "projects.list": { projects }, "threads.list": { threads }, "settings.get": { ui: {} } };
  act(() => line.said.forEach((r) => line.ways.heard(JSON.stringify({ id: r.id, result: result[r.method] }))));
  await settle();
  return line;
}

beforeEach(() => {
  localStorage.clear();
  made.length = 0;
  list.computers = [desk];
  list.asleep = [];
  app.own = false;
  useAuthStore.setState({ user: { id: "u1" } as never });
  // A phone.
  window.matchMedia = ((q: string) => ({ matches: q.includes("max-width"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

test("opens on the list, without a computer's name when there is only one, and goes into a project in a frame that has nothing of Promptly's", async () => {
  opened("c1");
  open();
  await says("c1", [project("p1", "Garden planner")], [thread("p1-main", "p1")]);
  expect(button(/^DESK/)).toBeUndefined();
  expect(made.every((m) => !m.ways.ask)).toBe(true);
  await press(/Garden planner/);
  expect(at).toBe("/projects?computer=c1&project=p1");
  expect(frame()?.getAttribute("src")).toMatch(/b1\/away\.html\?theme=(light|dark)&bare=1&on=DESK#\/p\/p1$/);
  expect(frame()?.getAttribute("sandbox")).not.toContain("allow-same-origin");
  // The page there says which chat it went on to, and its back leads to the list, where the frame stays loaded.
  const page = frame()?.contentWindow;
  const tell = (data: unknown) => act(() => void window.dispatchEvent(new MessageEvent("message", { data, source: page ?? null })));
  tell({ pp: "ready", bare: true });
  tell({ pp: "at", project: "p1", thread: "p1-main" });
  expect(at).toBe("/projects?computer=c1&thread=p1-main");
  tell({ pp: "back" });
  expect(at).toBe("/projects");
  expect(frame()).not.toBeNull();
});

test("lists each computer's projects under its name, and folds away one that is off", async () => {
  opened("c1", "c2");
  list.computers = [desk, other];
  open();
  await says("c1", [project("p1", "Garden planner")], [thread("p1-main", "p1", { status: "needs_you" })]);
  await says("c2", [project("p2", "Client portal")], []);
  expect(text()).toContain("DESK");
  expect(button(/Garden planner/)?.textContent).toContain("Needs you");
  expect(button(/^OTHER/)?.getAttribute("aria-expanded")).toBe("true");
  press(/^DESK/);
  expect(button(/^DESK/)?.textContent).toContain("1 needs you");
  // Put away and opened again while that computer is off: what it had is still known.
  act(() => root.unmount());
  document.body.innerHTML = "";
  list.computers = [desk];
  list.asleep = [{ id: "c2", name: "OTHER", seen: new Date().toISOString() }];
  open();
  expect(button(/^OTHER/)?.textContent).toMatch(/Off since/);
  expect(button(/^OTHER/)?.getAttribute("aria-expanded")).toBe("false");
  press(/Client portal/);
  expect(text()).toContain("OTHER is off");
  expect(text()).toContain("Client portal lives there");
});

test("a computer this device does not know is never opened by itself; asked for, it shows the number", async () => {
  list.computers = [desk];
  open();
  expect(made).toHaveLength(0);
  press(/^DESK/);
  const knock = lineTo("c1");
  expect(knock.ways.ask).toBe(true);
  act(() => knock.to({ is: "asking", code: "482 913" }));
  expect(text()).toContain("482 913");
  act(() => knock.to({ is: "open" }));
  await says("c1", [project("p1", "Garden planner")], []);
  expect(at).toBe("/projects");
  expect(button(/Garden planner/)).toBeDefined();
  expect(localStorage.getItem("promptly.projects.known.u1")).toContain("c1");
});

test("another device that asks is let in from here, once the number was compared", async () => {
  opened("c1");
  open();
  const line = await says("c1", [project("p1", "Garden planner")], []);
  const asking = { id: "q1", name: "Office laptop", code: "482 913", device: "d9" };
  act(() => line.ways.door?.(asking));
  expect(document.body.textContent).toContain("Let Office laptop open your projects?");
  expect(document.body.textContent).toContain("482 913");
  // Not at once: the tap may have been meant for what was there before.
  press("Let it in");
  expect(line.answers).toHaveLength(0);
  await act(async () => void (await new Promise((r) => setTimeout(r, 700))));
  press("Let it in");
  expect(line.answers).toEqual([[{ ...asking, at: "c1" }, true]]);
});

test("signing out leaves no names of projects behind", async () => {
  opened("c1");
  open();
  await says("c1", [project("p1", "Garden planner")], []);
  act(() => root.render(<div />));
  expect(localStorage.getItem("promptly.projects.known.u1")).toContain("Garden planner");
  act(() => useAuthStore.setState({ user: null }));
  expect(localStorage.getItem("promptly.projects.known.u1")).not.toContain("Garden planner");
});

test("a notification's chat opens at once, also with an older app that keeps its own list", async () => {
  opened("c1");
  open("/projects?computer=c1&thread=t7");
  expect(frame()?.getAttribute("src")).toContain("#/t/t7");
  act(() => void window.dispatchEvent(new MessageEvent("message", { data: { pp: "ready" }, source: frame()?.contentWindow ?? null })));
  expect(button("Back to your projects")).toBeDefined();
});

test("in Promptly's frame it has the way back to the board; as an app of its own it has not", () => {
  open();
  expect(button("Back to the board")).toBeDefined();
  expect(host.querySelector(".fr-over")).not.toBeNull();
  act(() => root.unmount());
  document.body.innerHTML = "";
  app.own = true;
  open();
  expect(button("Back to the board")).toBeUndefined();
  expect(host.querySelector(".fr-over")).toBeNull();
});

test("as a phone app of its own it has Promptly's bar, with the search in it, and none once a chat is open", async () => {
  app.own = true;
  opened("c1");
  open();
  await says("c1", [project("p1", "Garden planner"), project("p2", "Tax forms")], [thread("p1-main", "p1")]);
  const bar = host.querySelector(".dock");
  expect(button("Projects")?.getAttribute("aria-current")).toBe("page");
  expect(bar?.querySelector("input")?.getAttribute("aria-label")).toBe("Search projects");
  expect(host.querySelectorAll("input")).toHaveLength(1);
  await press("You");
  expect(text() + document.body.textContent).toContain("Log out");
  await press(/Garden planner/);
  // The page there has its message box in the bar's place, and lies over the list.
  expect(bar?.closest("[inert]")).not.toBeNull();
});

test("back on the board it is hidden, and stays as it was", () => {
  open();
  press("Back to the board");
  expect(at).toBe("/today");
  expect(host.querySelector("header")?.closest("[hidden]")).not.toBeNull();
});
