// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/api/client";
import type { ItemDoc } from "@/items/api";
import { useAuthStore } from "@/store/authStore";

import { ContactsPage } from "./ContactsPage";
import { split } from "./GroupChat";
import { blankContact, written } from "./model";
import { toContact } from "./NewPerson";
import type { Handle } from "./shared";
import type { ContactsData } from "./types";

const chris = { id: "u-chris", username: "chris", display_name: "Chris", avatar_url: null, color: null };
let person: Record<string, unknown> = {};

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
globalThis.CSS = { escape: (s: string) => s } as unknown as typeof CSS;
Element.prototype.scrollIntoView = () => {};
Element.prototype.scrollTo = (() => {}) as typeof Element.prototype.scrollTo;
window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })) as unknown as typeof window.matchMedia;
apiClient.defaults.adapter = async (config) => {
  const url = config.url ?? "";
  const data = /\/moments$/.test(url)
    ? { last: null, coming: [], moments: [] }
    : /\/people\/nudges/.test(url)
      ? { last: {}, soon: {}, users: {} }
      : /\/people\/house/.test(url)
        ? { people: [], gone: [] }
        : /\/people\/c\//.test(url)
          ? { name: "Sam Okafor", is_me: false, label: null, match: null, user: null, face: null, contact: { file_id: "f1", contact_id: "c1" }, photo_person_id: null, photos: null, rooms: [], sections: [], ...person }
          : [];
  return { data, status: 200, statusText: "OK", headers: {}, config };
};

const settings = { name_order: "first_last", sort_by: "first", phone_country: "", not_duplicates: [] } as unknown as ContactsData["settings"];
const sam = blankContact({ id: "c1", first: "Sam", last: "Okafor", phones: [{ label: "mobile", value: "0400 111 222" }] });

let now: ContactsData;
let set: (d: ContactsData) => void;
function Page({ start }: { start: ContactsData }) {
  const [data, setData] = useState(start);
  now = data;
  set = setData;
  const item = {
    fileId: "f1",
    data,
    revision: 1,
    canEdit: true,
    status: "saved",
    connected: true,
    update: (fn: (d: ContactsData) => void) =>
      setData((was) => {
        const d = structuredClone(was);
        fn(d);
        return d;
      }),
    runAction: async () => ({ summary: "", result: undefined as never }),
    undo: () => {},
    canUndo: false,
    accept: () => {},
    refresh: async () => {},
  } as unknown as Handle;
  return <ContactsPage item={item} isPhone={false} ask={() => {}} goTo={() => {}} doc={{ file_id: "f1", title: "Contacts" } as ItemDoc<ContactsData>} />;
}

describe("the person's page", () => {
  let host: HTMLDivElement;
  let root: Root;
  const wait = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));
  const show = async (data: ContactsData, url = "/apps/contacts/f1?c=c1") => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () =>
      root.render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={[url]}>
            <Page start={data} />
          </MemoryRouter>
        </QueryClientProvider>,
      ),
    );
    await wait();
  };
  const press = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name)!.click());
  beforeEach(() => {
    person = {};
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  // A contact can go while its page is open: deleted here, on another device,
  // or by an import being undone.
  it("says so when the person goes while it is open, and comes back if they return", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const both = { contacts: [sam], groups: [], settings };
    await show(both);
    expect(host.querySelector("h2")?.textContent).toBe("Sam Okafor");
    await act(async () => set({ ...both, contacts: [] }));
    expect(host.textContent).toContain("They aren’t in your contacts any more");
    await act(async () => set(both));
    expect(host.querySelector("h2")?.textContent).toBe("Sam Okafor");
    expect(errors.mock.calls.filter((c) => /hooks|Rendered (fewer|more)/i.test(String(c[0])))).toEqual([]);
    errors.mockRestore();
  });

  it("shows everything that was written before, in one list, and adds to it", async () => {
    const old = blankContact({
      ...sam,
      notes: "Two kids, Ana and Leo",
      met_how: "Swimming",
      remember: [{ id: "r1", text: "Allergic to peanuts", done: false, added: null }],
      topics: [{ id: "t1", text: "The new job", done: false, added: null }],
      gifts: [{ id: "g1", text: "A book", done: false, added: null }],
    });
    expect(written(old).map((w) => w.kind).sort()).toEqual(["ask", "gift", "met", "note", "remember"]);
    await show({ contacts: [old], groups: [], settings });
    for (const t of ["Two kids, Ana and Leo", "Swimming", "Allergic to peanuts", "The new job", "A book"]) expect(host.textContent).toContain(t);
    const box = host.querySelector<HTMLInputElement>('input[aria-label="Add something about Sam"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "Tickets to the game");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Gift idea");
    await press("Add");
    expect(now.contacts[0].gifts.map((g) => g.text)).toEqual(["A book", "Tickets to the game"]);
    expect(now.contacts[0]).toMatchObject({ notes: "Two kids, Ana and Leo", met_how: "Swimming", remember: old.remember, topics: old.topics });
  });

  it("asks once who somebody with the same name is, and never links by itself", async () => {
    person = { maybe: chris };
    await show({ contacts: [sam], groups: [], settings });
    expect(host.textContent).toContain("Is this the same Sam?");
    expect(now.contacts[0].promptly_user_id).toBe("");
    await press("Somebody else");
    expect(now.contacts[0]).toMatchObject({ promptly_user_id: "", not_user_ids: ["u-chris"] });
  });

  it("links them on a yes", async () => {
    person = { maybe: chris };
    await show({ contacts: [sam], groups: [], settings });
    await press("Yes, that’s them");
    expect(now.contacts[0]).toMatchObject({ promptly_user_id: "u-chris", promptly_username: "chris" });
  });

  it("has no House for somebody who doesn't live here", async () => {
    const tabs = () => [...host.querySelectorAll(".ct-tab")].map((t) => t.textContent);
    await show({ contacts: [sam], groups: [], settings }, "/apps/contacts/f1");
    expect(tabs()).toContain("House");
    await act(async () => useAuthStore.setState({ user: { id: "u-me", lives_here: false } as never }));
    expect(tabs()).toEqual(["Everyone", "Family", "Friends"]);
    await act(async () => useAuthStore.setState({ user: null }));
  });

  it("leaves out the parts you put away", async () => {
    await show({ contacts: [{ ...sam, hidden_parts: ["written"], remember: [{ id: "r", text: "A secret plan", done: false, added: null }] }], groups: [], settings });
    expect(host.textContent).not.toContain("A secret plan");
    expect(host.textContent).not.toContain("Worth remembering");
  });
});

describe("a group", () => {
  it("knows who the chat reaches, who has only an email, and who neither", () => {
    const a = blankContact({ id: "a", first: "A" });
    const b = blankContact({ id: "b", first: "B", emails: [{ label: "", value: "b@example.com" }] });
    const c = blankContact({ id: "c", first: "C", phones: [{ label: "", value: "0400 000 000" }] });
    const r = split([a, b, c], { a: chris as never });
    expect([r.here.map((h) => h.c.id), r.mail.map((x) => x.id), r.neither.map((x) => x.id)]).toEqual([["a"], ["b"], ["c"]]);
  });
});

it("a typed line becomes a contact with nothing lost", () => {
  const c = toContact({ first: "Nina", phones: [{ label: "mobile", value: "0412 555 777" }], relation: "Friend", remember: ["met at swimming"] });
  expect(c).toMatchObject({ first: "Nina", relation: "Friend", phones: [{ value: "0412 555 777" }] });
  expect(c.remember.map((r) => r.text)).toEqual(["met at swimming"]);
});
