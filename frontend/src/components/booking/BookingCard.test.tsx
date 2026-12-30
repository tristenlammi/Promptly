// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { bookingApi, type BookingRun } from "@/api/booking";

import { BookingCards } from "./BookingCard";

vi.mock("@/api/booking", () => ({
  bookingApi: Object.fromEntries(["get", "picture", "watch", "answer", "book", "done", "show", "stop", "again", "status", "saveDetails"].map((k) => [k, vi.fn()])),
}));
const api = vi.mocked(bookingApi);

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RUN: BookingRun = {
  id: "r1", state: "working", version: 3, computer: "STUDY-PC", computer_here: true, request: { what: "Haircut", place: "Harbour Hair" }, steps: ["Getting ready", "Opening harbour.example"],
  doing: "Opening harbour.example", question: null, card: null, result: null, event: null, picture: null, until: null, ended_at: null,
};
const TIME = { start: "2027-01-06T15:30", day: "Wed 6 Jan", long_day: "Wednesday 6 January", time: "3:30 pm", until: "4:15 pm", also: "" };
const CARD: NonNullable<BookingRun["card"]> = {
  ...TIME, id: "q9", version: 7, host: "harbour.example", url: "https://harbour.example/", place: "Harbour Hair", service: "Haircut", price: "", cancellation: "", address: "", phone: "",
  with_whom: "", for_whom: "", extra: "", near: "", unsure: [], name: "Eden", email: "eden@example.com",
};

let host: HTMLElement;
let root: Root;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
/** The next long polls wait until the test answers them. */
let answers: ((r: BookingRun) => void)[];

async function show(first: Partial<BookingRun>, steps: unknown[] = [{ meta: { booking: "r1" } }]) {
  answers = [];
  api.get.mockReset();
  api.get.mockResolvedValueOnce({ ...RUN, ...first }).mockImplementation(() => new Promise((ok) => answers.push(ok)));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <BookingCards steps={steps as never} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}
async function press(name: string) {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.includes(name));
  if (!b) throw new Error(`There is no button "${name}".`);
  act(() => b.click());
  await settle();
}
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent);
const watching = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Watch")?.getAttribute("aria-expanded");
const main = () => host.querySelectorAll('[data-variant="primary"]').length;

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("a booking's card", () => {
  test("is there for each booking a reply began, and for nothing else", async () => {
    await show({}, [{ meta: { booking: "r1" } }, { meta: { booking: "r1" } }, { meta: null }, { meta: { booking: 5 } }]);
    expect(host.querySelectorAll("section")).toHaveLength(1);
  });

  test("while it works: what it does, and no button that books", async () => {
    await show({});
    expect(host.textContent).toContain("Opening harbour.example");
    expect(buttons()).toEqual(["Watch", "Steps", "Stop"]);
    expect(api.watch).not.toHaveBeenCalled();
    expect(main()).toBe(0);
  });

  test("is watched while that is open, from one part of the way to the next, and not longer", async () => {
    let n = 0;
    const asked: AbortSignal[] = [];
    const bring: (() => void)[] = [];
    URL.createObjectURL = vi.fn(() => `blob:${++n}`);
    URL.revokeObjectURL = vi.fn();
    HTMLImageElement.prototype.decode = vi.fn(async () => {});
    api.watch.mockImplementation((_id, after, signal) => {
      asked.push(signal);
      return new Promise((ok) => bring.push(() => ok({ n: after + 1, image: new Blob() })));
    });
    await show({});
    await press("Watch");
    expect(host.textContent).toContain("The page comes in a moment");
    for (const src of ["blob:1", "blob:2"]) {
      await act(async () => bring.pop()?.());
      await settle();
      expect(host.querySelector("img")?.getAttribute("src")).toBe(src);
    }
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:1");
    expect(api.watch.mock.calls.map((c) => c[1])).toEqual([0, 1, 2]);
    await press("Open it on STUDY-PC");
    expect(api.show).toHaveBeenCalledWith("r1");
    // The press that books: still open. They took the window over: it says so.
    await act(async () => answers.shift()?.({ ...RUN, version: 8, state: "booking", card: CARD, held: true }));
    await settle();
    expect(watching()).toBe("true");
    expect(host.textContent).toContain("Waiting for you");
    // The chat draws the reply anew: still open.
    act(() => root.unmount());
    host.remove();
    await show({});
    expect(watching()).toBe("true");
    await press("Watch");
    expect(asked.every((s) => s.aborted)).toBe(true);
    expect(host.querySelector("img")).toBeNull();
  });

  test("Book it sends the number of the card that is shown, once", async () => {
    let done: (r: BookingRun) => void = () => {};
    api.book.mockImplementation(() => new Promise((ok) => (done = ok)));
    await show({ state: "ready", card: CARD });
    expect(host.textContent).toContain("Wednesday 6 January");
    expect(host.textContent).toContain("PriceNot shown");
    expect(main()).toBe(1);
    await press("Book it");
    await press("Book it");
    expect(api.book.mock.calls).toEqual([["r1", 7]]);
    done({ ...RUN, version: 9, state: "booking", card: CARD });
    await settle();
    // Once it is pressed there is nothing to stop any more.
    expect(buttons()).toEqual(["Watch", "Steps"]);
  });

  test("an answer that is older than what is shown changes nothing", async () => {
    api.book.mockResolvedValue({ ...RUN, version: 9, state: "booking", card: CARD });
    await show({ state: "ready", card: CARD });
    await press("Book it");
    await act(async () => answers.shift()?.({ ...RUN, version: 4, state: "ready", card: CARD }));
    await settle();
    expect(host.querySelector("section")?.dataset.state).toBe("booking");
  });

  test("a page that doesn't say the day is shown at once", async () => {
    api.picture.mockResolvedValue(new Blob());
    await show({ state: "ready", card: { ...CARD, unsure: ["day", "price"] }, picture: 2 });
    expect(host.textContent).toContain("The page doesn't show the day and the price here.");
    expect(buttons()).toContain("Hide the page");
  });

  test("what the site wants them to agree to is on the card", async () => {
    await show({ state: "ready", card: { ...CARD, agrees: ["I agree to the cancellation terms"] } });
    expect(host.textContent).toContain("You agree toI agree to the cancellation terms");
  });

  test("the chosen login goes to its own question", async () => {
    api.answer.mockResolvedValue({ ...RUN, version: 5 });
    await show({ state: "asking", question: { id: "q2", kind: "login", text: "Which account?", logins: [{ id: "l1", title: "Home", name: "a@x.example" }, { id: "l2", title: "", name: "b@x.example" }] } });
    expect(main()).toBe(0);
    await press("b@x.example");
    expect(api.answer).toHaveBeenCalledWith("r1", "q2", "l2", "");
  });

  test("what is theirs to do waits for a computer that is away", async () => {
    await show({ state: "yours", computer_here: false, question: { id: "q3", kind: "unlock", text: "Unlock Passwords on your computer" } });
    expect(host.textContent).toContain("STUDY-PC isn't there right now");
    expect([...host.querySelectorAll("button")].find((b) => b.textContent === "Show at my computer")?.disabled).toBe(true);
    expect(main()).toBe(1);
  });

  test("the calendar is only said to have failed when it did", async () => {
    const done = { state: "booked" as const, ended_at: "2026-12-30T00:00:00Z", card: CARD };
    await show({ ...done, result: { no_event: true } });
    expect(host.textContent).toContain("couldn't be put in your calendar");
    act(() => root.unmount());
    host.remove();
    // The event was there, and they deleted it since.
    await show({ ...done, result: {} });
    expect(host.textContent).toContain("Booked");
    expect(host.textContent).not.toContain("calendar");
  });

  test("after a press that nobody confirmed it isn't simply begun again", async () => {
    await show({ state: "failed", ended_at: "2026-12-30T00:00:00Z", result: { why: "The page didn't confirm it.", pressed: true, phone: "02 5550 0142" } });
    expect(host.textContent).toContain("Ask whether it's booked");
    expect(buttons()).toEqual([]);
    expect(host.querySelector("a")?.getAttribute("href")).toBe("tel:0255500142");
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  test("a booking of somebody else's isn't there", async () => {
    await show({});
    act(() => root.unmount());
    host.remove();
    api.get.mockReset().mockRejectedValue({ response: { status: 404 } });
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    act(() => root.render(<QueryClientProvider client={new QueryClient()}><BookingCards steps={[{ meta: { booking: "r1" } }] as never} /></QueryClientProvider>));
    await settle();
    expect(host.innerHTML).toBe("");
  });
});
