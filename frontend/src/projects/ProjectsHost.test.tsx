// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { OpenComputer } from "@/api/computerModels";

const list = vi.hoisted(() => ({ computers: [] as OpenComputer[] }));
vi.mock("./computers", async (real) => ({ ...(await real<object>()), useOpenComputers: () => ({ computers: list.computers, known: true }) }));

import { rememberComputer } from "./computers";
import { ProjectsHost } from "./ProjectsHost";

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
          <ProjectsHost />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

beforeEach(() => {
  localStorage.clear();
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
