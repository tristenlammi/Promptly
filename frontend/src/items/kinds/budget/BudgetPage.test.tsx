// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { apiClient } from "@/api/client";
import type { ItemViewProps } from "@/items/types";
import type { ItemHandle } from "@/items/useItem";
import { useToastStore } from "@/store/toastStore";

import { BudgetPage } from "./BudgetPage";
import type { BudgetData, Txn } from "./types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = () => {};
Object.defineProperty(document, "scrollingElement", { value: document.documentElement });
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
window.matchMedia = ((q: string) => ({ matches: /reduced-motion/.test(q), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;

const kinds = [["groceries", "Groceries"], ["eating_out", "Eating out"], ["fun", "Fun"]].map(([id, name]) => ({ id, name, group_id: "kinds", kind: "expense", emoji: "", budget_cents: 0, rollover: false, hidden: false }));
const file = (transactions: Partial<Txn>[]) =>
  ({ settings: { currency: "AUD", onboarded: true, style: "simple" }, transactions, accounts: [], groups: [], categories: kinds, months: [], rules: [], goals: [], subscriptions: [], pays: [{ id: "p", name: "Pay", amount_cents: 200000, frequency: "fortnightly", next: "2027-01-07" }], money: {} }) as unknown as BudgetData;

let calls: { method: string; url: string; body: Record<string, unknown> }[] = [];
let data: BudgetData;
/** A pretend server: the number is $1,000 less what the file has spent. */
apiClient.defaults.adapter = async (config) => {
  const url = config.url ?? "";
  const body = typeof config.data === "string" ? JSON.parse(config.data) : {};
  calls.push({ method: config.method ?? "", url, body });
  const free = 100_000 + data.transactions.reduce((n, t) => n + t.amount_cents, 0);
  let out: unknown = {};
  if (url.endsWith("/now"))
    out = {
      revision: 1, where: null, bills: {}, savings: [], people: [], mine: true, bring: 0, tidy: false,
      number: { ok: true, needs: null, say: `$${free / 100}`, currency: "AUD", today: "2026-12-29", free_cents: free, free_text: "", over: false, per_day_cents: 10000, per_day_text: "$100", start: "2026-12-24", payday: "2027-01-07", payday_text: "Thursday 7 January", late: false, days: 9, length: 14, gone: 5, lines: [{ key: "pay", label: "Pay", cents: 200000 }], spent_cents: 0, unsorted: 0, unsorted_ids: [], pot_cents: 0, starts: [], left_over_cents: 0, help: null, nudge: null },
    };
  else if (url.endsWith("/house")) out = { invites: [] };
  else if (url.endsWith("/ask")) out = { answer: "Yes. You'd have $520 left.", more: "" };
  else if (url.endsWith("/kind")) out = { kind: "groceries" };
  return { data: out, status: 200, statusText: "OK", headers: {}, config };
};

let host: HTMLDivElement;
let root: Root;
function Page() {
  const [d, setD] = useState(data);
  const [rev, setRev] = useState(1);
  data = d;
  const item = {
    fileId: "f1", data: d, revision: rev, canEdit: true, status: "saved", connected: true,
    update: (fn: (x: BudgetData) => void) => {
      const next = structuredClone(data);
      fn(next);
      data = next;
      setD(next);
      setRev((r) => r + 1);
    },
    saveNow: () => {}, undo: () => {}, canUndo: false, accept: () => {}, refresh: async () => {},
    runAction: async () => ({ summary: "", result: {} }),
  } as unknown as ItemHandle<BudgetData>;
  const doc = { file_id: "f1", title: "Budget", is_owner: true } as ItemViewProps<BudgetData>["doc"];
  return <BudgetPage {...({ item, isPhone: true, ask: () => {}, goTo: () => {}, doc } as unknown as ItemViewProps<BudgetData>)} />;
}
async function open(at: string, rows: Partial<Txn>[] = []) {
  data = file(rows);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[at]}>
          <Page />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const text = () => document.body.textContent ?? "";
async function say(words: string) {
  const box = document.querySelector<HTMLTextAreaElement>(".bu-box textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => void box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await settle();
}

beforeEach(() => {
  calls = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useToastStore.setState({ toasts: [] });
  vi.restoreAllMocks();
});

it("adds a plain line without asking anybody, and takes it back", async () => {
  await open("/apps/budget/f1");
  expect(text()).toContain("$1,000");
  await say("lunch 14.50");
  expect(data.transactions).toMatchObject([{ payee: "Lunch", amount_cents: -1450, category_id: "eating_out" }]);
  expect(text()).toContain("$985");
  expect(calls.filter((c) => /\/(ask|kind)$/.test(c.url))).toEqual([]);
  await act(async () => useToastStore.getState().toasts[0].action!.onClick());
  await settle();
  expect(data.transactions).toEqual([]);
  expect(text()).toContain("$1,000");
});

it("adds what it doesn't know at once, and finds the kind after", async () => {
  await open("/apps/budget/f1");
  await say("Marlow & Finch 23.40");
  expect(calls.find((c) => c.url.endsWith("/kind"))?.body).toEqual({ name: "Marlow & Finch" }); // the name only
  expect(data.transactions[0]).toMatchObject({ category_id: "groceries", category_by: "auto" });
});

it("answers a question right there, and never takes it for a purchase", async () => {
  await open("/apps/budget/f1");
  await say("Can we afford tyres at 480?");
  expect(text()).toContain("You'd have $520 left");
  expect(data.transactions).toEqual([]);
  await say("lunch");
  expect(text()).toContain("How much was it?");
});

it("keeps old addresses working", async () => {
  const rows = [{ id: "t1", date: "2026-12-28", amount_cents: -2340, payee: "Marlow & Finch" }];
  await open("/apps/budget/f1?tab=transactions&txn=t1", rows);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Marlow & Finch");
  await act(async () => root.unmount());
  root = createRoot(host);
  await open("/apps/budget/f1?tab=subscriptions", rows);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Bills");
  await act(async () => root.unmount());
  root = createRoot(host);
  await open("/apps/budget/f1?tab=transactions", rows);
  expect(text()).toContain("All purchases");
});
