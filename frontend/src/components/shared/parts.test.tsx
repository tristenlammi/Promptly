// @vitest-environment jsdom
/** How the shared parts behave: keyboard, where the focus goes, what a screen
 *  reader is told. How they look is on /dev/parts. */
import fs from "node:fs";
import path from "node:path";

import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ActionCard } from "./ActionCard";
import { Button } from "./Button";
import { Card } from "./Card";
import { CheckRow } from "./CheckRow";
import { Composer } from "./Composer";
import { confirm, ConfirmHost } from "./ConfirmDialog";
import { Dialog } from "./Dialog";
import { SearchField, TextInput } from "./Field";
import { IconButton } from "./IconButton";
import { ListDetail } from "./ListDetail";
import { List, ListRow } from "./ListRow";
import { Menu, MenuButton } from "./Menu";
import { PageHeader } from "./PageHeader";
import { Segmented } from "./Segmented";
import { ShareDialog } from "./ShareDialog";
import { Tile } from "./Tile";
import { Toggle, ToggleRow } from "./Toggle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
let phone = false;

beforeEach(() => {
  phone = false;
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: phone && /max-width|coarse/.test(q), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => window.setTimeout(f, 0));
  vi.stubGlobal("cancelAnimationFrame", (n: number) => window.clearTimeout(n));
  // jsdom has no layout, and so calls everything hidden: this one decides by ``hidden``.
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get(this: HTMLElement) { return this.closest("[hidden]") ? null : this.parentElement; } });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const draw = (ui: ReactNode) => act(() => root.render(<MemoryRouter>{ui}</MemoryRouter>));
const wait = (ms = 20) => act(() => new Promise((r) => setTimeout(r, ms)));
const $ = <T extends HTMLElement = HTMLElement>(css: string) => document.querySelector<T>(css) as T;
const named = (role: string, name: string) =>
  [...document.querySelectorAll<HTMLElement>(role === "button" ? "button" : `[role=${role}]`)].find((e) => (e.getAttribute("aria-label") ?? e.textContent) === name) as HTMLElement;
const click = (el: Element) => act(() => el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
const key = (k: string, el: Element = document.activeElement as Element, more: KeyboardEventInit = {}) => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...more });
  act(() => void el.dispatchEvent(e));
  return e;
};
const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set?.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

// ---- Dialog

function Asks({ inner, ...rest }: { inner?: ReactNode } & Partial<Parameters<typeof Dialog>[0]>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open it</button>
      <Dialog title="New event" footer={<Button onClick={() => setOpen(false)}>Save</Button>} {...rest} open={open} onClose={() => setOpen(false)}>
        {inner ?? <TextInput aria-label="What" />}
      </Dialog>
    </>
  );
}
const openIt = async () => {
  const b = named("button", "Open it");
  b.focus();
  click(b);
  await wait();
  return b;
};

it("a dialog takes the keyboard, keeps it in, and gives it back", async () => {
  draw(<Asks />);
  const opener = await openIt();
  const dlg = $("[role=dialog]");
  expect(dlg.getAttribute("aria-modal")).toBe("true");
  expect(document.getElementById(dlg.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("New event");
  expect(document.activeElement).toBe($("input"));
  // From the last one Tab goes round to the first, and back.
  named("button", "Save").focus();
  expect(key("Tab").defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(named("button", "Close"));
  key("Tab", undefined, { shiftKey: true });
  expect(document.activeElement).toBe(named("button", "Save"));
  key("Escape");
  await wait();
  expect(document.activeElement).toBe(opener);
  await wait(200);
  expect($("[role=dialog]")).toBeNull();
  expect(document.body.style.overflow).toBe("");
});

it("on a phone it is a sheet, and does not open the keyboard by itself", async () => {
  phone = true;
  draw(<Asks />);
  await openIt();
  expect($("[role=dialog]").dataset.sheet).toBe("true");
  expect(document.activeElement).toBe($("[role=dialog]"));
});

it("data-autofocus says where the keyboard goes, on a phone as well", async () => {
  phone = true;
  draw(<Asks inner={<input aria-label="Name" data-autofocus="" />} />);
  await openIt();
  expect(document.activeElement).toBe($("[data-autofocus]"));
});

it("Escape closes only the dialog on top, and not what a field in it used it for", async () => {
  draw(
    <Asks
      inner={
        <>
          <SearchFieldHere />
          <Button onClick={() => void confirm({ title: "Sure?", message: "Really." })}>Ask</Button>
        </>
      }
    />,
  );
  act(() => undefined);
  await openIt();
  const box = $<HTMLInputElement>("[role=searchbox]");
  type(box, "ben");
  key("Escape", box);
  expect(box.value).toBe("");
  expect(document.querySelectorAll("[role=dialog][aria-modal]")).toHaveLength(1);
  click(named("button", "Ask"));
  await wait();
  expect(document.querySelectorAll("[role=dialog][aria-modal]")).toHaveLength(2);
  key("Escape");
  await wait();
  expect(document.querySelectorAll("[role=dialog][aria-modal]")).toHaveLength(1);
  key("Escape");
  await wait();
  expect(document.querySelectorAll("[role=dialog][aria-modal]")).toHaveLength(0);
});
function SearchFieldHere() {
  const [q, setQ] = useState("");
  return (
    <>
      <SearchField value={q} onChange={setQ} />
      <ConfirmHost />
    </>
  );
}

it("a dialog that must not get lost closes with its button only", async () => {
  draw(<Asks dismissible={false} />);
  await openIt();
  key("Escape");
  click($("[data-veil]"));
  await wait(200);
  expect($("[role=dialog]")).not.toBeNull();
  click(named("button", "Close"));
  await wait(200);
  expect($("[role=dialog]")).toBeNull();
});

it("a parent that draws again does not take the keyboard away", async () => {
  function Again() {
    const [v, setV] = useState("");
    return (
      <Dialog open onClose={() => undefined} title="Two">
        <TextInput aria-label="One" />
        <TextInput aria-label="Two" value={v} onChange={(e) => setV(e.target.value)} />
      </Dialog>
    );
  }
  draw(<Again />);
  await wait();
  const two = $<HTMLInputElement>("input[aria-label=Two]");
  two.focus();
  type(two, "x");
  await wait();
  expect(document.activeElement).toBe(two);
});

it("something that deletes starts on Cancel", async () => {
  draw(<ConfirmHost />);
  let said: boolean | null = null;
  act(() => void confirm({ message: "Delete it?", confirmLabel: "Delete", danger: true }).then((ok) => (said = ok)));
  await wait();
  expect(document.activeElement).toBe(named("button", "Cancel"));
  click(named("button", "Delete"));
  await wait(200);
  expect(said).toBe(true);
});

// ---- Choosing

it("segmented: one stop for Tab, arrows move it, past what can't be chosen", () => {
  function Seg() {
    const [v, setV] = useState("day");
    return (
      <Segmented
        label="View"
        value={v}
        onChange={setV}
        options={[
          { value: "day", label: "Day" },
          { value: "week", label: "Week", disabled: true },
          { value: "month", label: "Month" },
        ]}
      />
    );
  }
  draw(<Seg />);
  expect($("[role=radiogroup]").getAttribute("aria-label")).toBe("View");
  expect(document.querySelectorAll("[role=radio][tabindex='0']")).toHaveLength(1);
  named("radio", "Day").focus();
  key("ArrowRight");
  expect(named("radio", "Month").getAttribute("aria-checked")).toBe("true");
  expect(document.activeElement).toBe(named("radio", "Month"));
  key("ArrowRight");
  expect(named("radio", "Day").getAttribute("aria-checked")).toBe("true");
  key("End");
  expect(document.activeElement).toBe(named("radio", "Month"));
});

it("a toggle says it is a switch, and its whole line turns it", () => {
  const set = vi.fn();
  draw(
    <>
      <Toggle label="Weather" checked={false} onChange={set} />
      <ToggleRow title="Birthdays" checked onChange={set} />
    </>,
  );
  const [a, b] = document.querySelectorAll<HTMLElement>("[role=switch]");
  expect(a.getAttribute("aria-checked")).toBe("false");
  click(a);
  expect(set).toHaveBeenLastCalledWith(true);
  expect(b.textContent).toBe("Birthdays");
  click(b);
  expect(set).toHaveBeenLastCalledWith(false);
});

it("a check row ticks with its circle and opens with its words", () => {
  const tick = vi.fn();
  const open = vi.fn();
  draw(<CheckRow done={false} onChange={tick} title="Ring the dentist" onOpen={open} />);
  const box = $("[role=checkbox]");
  expect(box.getAttribute("aria-label")).toBe("Ring the dentist");
  click(box);
  expect(tick).toHaveBeenCalledWith(true);
  expect(open).not.toHaveBeenCalled();
  click(named("button", "Ring the dentist").nextElementSibling as Element);
  expect(open).toHaveBeenCalledOnce();
});

it("a tick hops when it is made, not when a page of done things opens", () => {
  draw(<CheckRow done onChange={() => undefined} title="Old" />);
  expect($("[data-pop]")).toBeNull();
  draw(<CheckRow done={false} onChange={() => undefined} title="Old" />);
  draw(<CheckRow done onChange={() => undefined} title="Old" />);
  expect($("[data-pop]")).not.toBeNull();
});

// ---- Rows, cards, tiles

it("a row is a button or a link, and its own buttons are beside it, never in it", () => {
  const open = vi.fn();
  draw(
    <List label="People">
      <ListRow title="Ben" unread={3} selected onClick={open} action={<IconButton label="Call Ben" icon={() => null} />} />
      <ListRow title="Cleo" to="/people/cleo" />
      <ListRow title="Only words" />
    </List>,
  );
  expect(document.querySelectorAll("button button, a button")).toHaveLength(0);
  const row = $("button.ui-row");
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(row.textContent).toContain("3 new");
  click(named("button", "Call Ben"));
  expect(open).not.toHaveBeenCalled();
  expect($("a.ui-row").getAttribute("href")).toBe("/people/cleo");
  expect(document.querySelectorAll(".ui-row")).toHaveLength(3);
});

it("a key pressed on a button in a card is not the card's", () => {
  const card = vi.fn();
  draw(
    <Card onClick={card}>
      <button>In it</button>
    </Card>,
  );
  key("Enter", named("button", "In it"));
  expect(card).not.toHaveBeenCalled();
  key("Enter", $("[role=button]"));
  key(" ", $("[role=button]"));
  expect(card).toHaveBeenCalledTimes(2);
});

it("a tile opens by its name, and what is in it keeps its own", () => {
  const open = vi.fn();
  const inner = vi.fn();
  draw(
    <Tile title="Tasks" onOpen={open}>
      <button onClick={inner}>Tick</button>
    </Tile>,
  );
  expect($("section").getAttribute("aria-label")).toBe("Tasks");
  click(named("button", "Tick"));
  expect(open).not.toHaveBeenCalled();
  click(named("button", "Tasks"));
  expect(open).toHaveBeenCalledOnce();
});

it("an action card says what happened, and loudly when it failed", () => {
  draw(<ActionCard state="working" title="Adding it" actions={[{ label: "Yes", onClick: () => undefined }]} />);
  expect($("[role=status]").getAttribute("aria-busy")).toBe("true");
  expect((named("button", "Yes") as HTMLButtonElement).disabled).toBe(true);
  draw(<ActionCard state="failed" title="Couldn't add it" />);
  expect($("[role=alert]").textContent).toBe("Couldn't add it");
});

it("a button that is working can't be pressed again", () => {
  const go = vi.fn();
  draw(<Button loading onClick={go}>Save</Button>);
  const b = named("button", "Save") as HTMLButtonElement;
  expect([b.disabled, b.getAttribute("aria-busy")]).toEqual([true, "true"]);
});

it("an icon button says how many are new", () => {
  draw(<IconButton label="News" icon={() => null} count={4} />);
  expect($("button").getAttribute("aria-label")).toBe("News, 4 new");
});

// ---- Pages

it("the page's main action is a button at the top, and floats on a phone", () => {
  const add = vi.fn();
  const header = <PageHeader title="Calendar" sections={[{ value: "a", label: "Week" }, { value: "b", label: "Month" }]} section="a" onSection={() => undefined} action={{ label: "New event", onClick: add }} />;
  draw(header);
  expect($("h1").textContent).toBe("Calendar");
  expect($("[role=tablist]").getAttribute("aria-label")).toBe("Calendar: parts");
  expect(named("button", "New event").closest(".ui-head-end")).not.toBeNull();
  act(() => root.unmount());
  root = createRoot(host);
  phone = true;
  draw(header);
  expect(document.querySelectorAll("button.ui-float")).toHaveLength(1);
  click($(".ui-float"));
  expect($(".ui-float").getAttribute("aria-label")).toBe("New event");
  expect(add).toHaveBeenCalledOnce();
});

function Both() {
  const [who, setWho] = useState<string | null>(null);
  return (
    <ListDetail
      label="People"
      open={!!who}
      onBack={() => setWho(null)}
      list={["Ada", "Ben"].map((n) => (
        <ListRow key={n} title={n} onClick={() => setWho(n)} selected={who === n} />
      ))}
      detail={<PageHeader title={`About ${who}`} />}
      empty="Choose somebody"
    />
  );
}

it("list and detail: side by side on a computer", () => {
  draw(<Both />);
  expect(host.textContent).toContain("Choose somebody");
  click(named("button", "Ben"));
  expect($("h1").textContent).toBe("About Ben");
  expect($("[aria-label=People]").hidden).toBe(false);
  expect(named("button", "Back")).toBeUndefined();
});

it("list and detail: one at a time on a phone, and back to the row it came from", () => {
  phone = true;
  draw(<Both />);
  const ben = named("button", "Ben");
  ben.focus();
  click(ben);
  expect($("[aria-label=People]").hidden).toBe(true);
  expect(document.activeElement).toBe($("[aria-label=Details]"));
  click(named("button", "Back"));
  expect($("[aria-label=People]").hidden).toBe(false);
  expect($("[aria-label=Details]")).toBeNull();
  expect(document.activeElement).toBe(named("button", "Ben"));
});

// ---- Writing

it("the composer sends with Enter, not with Shift, nor while a word is being picked", () => {
  const send = vi.fn();
  function Box() {
    const [v, setV] = useState("");
    return <Composer label="Ask" value={v} onChange={setV} onSend={() => send(v)} />;
  }
  draw(<Box />);
  const box = $<HTMLTextAreaElement>("textarea");
  expect(named("button", "Send")).toBeUndefined();
  key("Enter", box);
  expect(send).not.toHaveBeenCalled();
  type(box, "hello");
  key("Enter", box, { shiftKey: true });
  key("Enter", box, { isComposing: true });
  expect(send).not.toHaveBeenCalled();
  expect(key("Enter", box).defaultPrevented).toBe(true);
  expect(send).toHaveBeenCalledWith("hello");
  expect(named("button", "Send")).toBeDefined();
});

it("while an answer comes in, the button stops it", () => {
  const stop = vi.fn();
  draw(<Composer label="Ask" value="" onChange={() => undefined} onSend={() => undefined} busy onStop={stop} />);
  click(named("button", "Stop"));
  expect(stop).toHaveBeenCalledOnce();
});

// ---- Menu and sharing

it("a menu: arrows, Escape, and back to its button", async () => {
  const pick = vi.fn();
  draw(<MenuButton label="More" items={[{ label: "Rename", onSelect: pick }, { label: "Not now", disabled: true, onSelect: pick }, { label: "Delete", danger: true, onSelect: pick }]} />);
  const b = named("button", "More");
  b.focus();
  click(b);
  await wait();
  expect(b.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement?.textContent).toBe("Rename");
  key("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Delete");
  key("Escape");
  await wait(200);
  expect($("[role=menu]")).toBeNull();
  expect(document.activeElement).toBe(b);
  expect(pick).not.toHaveBeenCalled();
});

it("sharing: the owner first and fixed, others can be changed only by who may", () => {
  const people = [
    { id: "b", name: "Ben", role: "view" },
    { id: "a", name: "Ada", owner: true, role: "edit" },
  ];
  const roles = [
    { value: "edit", label: "Can edit" },
    { value: "view", label: "Can look" },
  ];
  const remove = vi.fn();
  draw(<ShareDialog open onClose={() => undefined} what="List" people={people} roles={roles} onRole={() => undefined} onRemove={remove} />);
  const rows = [...document.querySelectorAll("[role=dialog] li")];
  expect(rows[0].textContent).toContain("Owner");
  expect(rows[0].querySelector("select")).toBeNull();
  expect(rows[1].querySelector("select")?.value).toBe("view");
  click(named("button", "Remove Ben"));
  expect(remove).toHaveBeenCalledWith("b");
  draw(<ShareDialog open onClose={() => undefined} what="List" people={people} roles={roles} />);
  expect($("[role=dialog] select")).toBeNull();
  expect($("[role=dialog] h2").textContent).toBe("Who has “List”");
});

// ---- What the style sheets promise

const here = (p: string) => fs.readFileSync(path.resolve(__dirname, p), "utf8");

it("nothing moves for somebody who asked for that", () => {
  // In a file of its own since the vault's page, which doesn't have index.css, takes it too.
  expect(here("../../index.css")).toContain("styles/motion.css");
  const css = here("../../styles/motion.css");
  const calm = css.slice(css.indexOf("prefers-reduced-motion: reduce"));
  expect(calm).toMatch(/animation-duration:\s*0\.01ms !important/);
  expect(calm).toMatch(/transition-duration:\s*0\.01ms !important/);
});

it("the parts take every colour and time from the tokens", () => {
  const css = here("shared.css").replace(/\/\*[\s\S]*?\*\//g, "");
  // White and black on a fill or a shadow are the only plain ones.
  const plain = (css.match(/#[0-9a-f]{3,8}\b/gi) ?? []).filter((c) => !["#fff", "#000"].includes(c));
  expect(plain).toEqual([]);
  const times = (css.match(/\btransition:[^;]+;/g) ?? []).filter((t) => /[\d.]+m?s\b/.test(t));
  expect(times).toEqual([]);
});

it("a right-click menu goes when somebody scrolls, not when the page moves or says resize by itself", async () => {
  const onClose = vi.fn();
  act(() => root.render(<Menu open onClose={onClose} anchor={{ x: 10, y: 10 }} items={[{ label: "Open", onSelect: () => {} }]} label="More" />));
  await act(async () => { window.dispatchEvent(new Event("resize")); });
  expect(onClose).not.toHaveBeenCalled();
  // A message arrived and the list moved: nobody scrolled.
  await act(async () => { document.dispatchEvent(new Event("scroll")); });
  expect(document.querySelector("[role=menu]")).toBeTruthy();
  await act(async () => { document.dispatchEvent(new Event("wheel")); });
  await act(async () => { document.dispatchEvent(new Event("scroll")); });
  expect(onClose).toHaveBeenCalled();
});
