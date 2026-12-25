// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { OpenComputer } from "@/api/computerModels";

const list = vi.hoisted(() => ({ computers: [] as OpenComputer[] }));
vi.mock("./computers", async (real) => ({ ...(await real<object>()), useOpenComputers: () => ({ computers: list.computers, known: true }) }));

const app = vi.hoisted(() => ({ own: false, beside: false }));
vi.mock("@/lib/appLaunch", async (real) => ({ ...(await real<object>()), isOwnAppWindow: (k: string) => app.own && k === "projects" }));
vi.mock("@/rtc/voice/androidApp", async (real) => ({ ...(await real<object>()), projectsIsItsOwnApp: () => app.own || app.beside }));

import { rememberComputer } from "./computers";
import { ProjectsHost } from "./ProjectsHost";
import { SidebarSides } from "./SidesSwitch";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const desk = { id: "c1", name: "DESK", page: "/api/computer-models/ui/a/b1/away.html" };
const other = { id: "c2", name: "OTHER", page: "/api/computer-models/ui/c/b1/away.html" };
let host: HTMLElement;
let root: Root;
const frame = () => host.querySelector("iframe");

function open() {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/projects"]}>
          <nav>
            <SidebarSides />
          </nav>
          <ProjectsHost />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
  app.own = app.beside = false;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("the only computer opens, in a frame that has nothing of Promptly's, with its name shown", () => {
  list.computers = [desk];
  open();
  expect(frame()?.getAttribute("src")).toContain(desk.page);
  expect(frame()?.getAttribute("sandbox")).not.toContain("allow-same-origin");
  expect(host.querySelector("header")?.textContent).toContain("DESK");
});

test("another computer is never opened in the place of the one used before", () => {
  rememberComputer(desk.id);
  list.computers = [other];
  open();
  expect(frame()).toBeNull();
  const choice = [...host.querySelectorAll("button")].find((b) => b.textContent === "OTHER");
  act(() => choice?.click());
  expect(frame()?.getAttribute("src")).toContain(other.page);
});

const names = (where: string) => [...host.querySelectorAll(`${where} button`)].map((b) => b.textContent);

test("in a browser the switch is there, in the menu and over Projects", () => {
  list.computers = [desk];
  open();
  expect(names("nav")).toEqual(["Promptly", "Projects"]);
  expect(names("header")).toEqual(["Promptly", "Projects"]);
});

test("as the phone's own app it has no switch, and a bar only to choose between computers", () => {
  app.own = true;
  list.computers = [desk];
  open();
  expect(frame()).not.toBeNull();
  expect(host.querySelector("header")?.hidden).toBe(true);
  expect(names("")).toEqual([]);
  act(() => root.unmount());
  rememberComputer(desk.id);
  list.computers = [desk, other];
  open();
  expect(host.querySelector("header")?.hidden).toBe(false);
  expect(host.querySelectorAll("header option")).toHaveLength(2);
  expect(names("header")).toEqual([]);
});

test("Promptly on that phone has no switch either; opened inside it, Projects has the way back", () => {
  app.beside = true;
  list.computers = [desk];
  open();
  expect(names("nav")).toEqual([]);
  expect(names("header")).toEqual(["Promptly"]);
  act(() => host.querySelector<HTMLButtonElement>("header button")?.click());
  expect(frame()?.closest("[hidden]")).not.toBeNull();
});
