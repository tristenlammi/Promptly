// @vitest-environment jsdom
// The app's vault never outlasts the person it belongs to (useDesktopApp.ts).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, test, vi } from "vitest";

const left = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/desktop", () => ({ desktopInfo: async () => null, desktopBadge: vi.fn(), desktopVault: vi.fn(), desktopVaultLeft: left, onDesktopOpen: () => undefined }));
vi.mock("@/lib/desktopKeep", () => ({ offerKeeping: () => undefined }));
vi.mock("@/lib/desktopNotifications", () => ({ startDesktopNotifications: vi.fn(), stopDesktopNotifications: vi.fn() }));
vi.mock("@/api/badges", () => ({ badgesApi: { get: async () => ({}) } }));

import { useDesktopApp } from "./useDesktopApp";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function App({ who }: { who?: string }) {
  useDesktopApp(who);
  return null;
}

test("signing out, or somebody else signing in, locks the vault; signing in doesn't", async () => {
  const root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  const as = (who?: string) => act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><App who={who} /></MemoryRouter></QueryClientProvider>));
  await as();
  await as("ana");
  await as("ana");
  expect(left).toHaveBeenCalledTimes(0);
  await as();
  expect(left).toHaveBeenCalledTimes(1);
  await as("bo");
  expect(left).toHaveBeenCalledTimes(1);
  await as("cy");
  expect(left).toHaveBeenCalledTimes(2);
});
