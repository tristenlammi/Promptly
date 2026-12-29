import { create } from "zustand";

import type { AttachedFile } from "@/components/chat/AttachmentPickerModal";
import { createChatStore } from "@/store/chatStore";

/** The panel's own chat: what's said in it, and the answer coming in. Apart
 *  from the chat page's, so both can be answering at once. */
export const askChat = createChatStore();

/** Something handed to the panel from a page or the dock's box. */
export interface AskSeed {
  text: string;
  /** Asked at once; `false` only puts it in the box, to finish and send. */
  send?: boolean;
  /** Look on the internet first. */
  web?: boolean;
  files?: AttachedFile[];
}

const WIDTH = "promptly.ask.width";
const OPEN = "promptly.ask.open";
export const NARROWEST = 300;
export const WIDEST = 640;
export const USUAL = 340;

const read = (store: "localStorage" | "sessionStorage", key: string): string | null => {
  try {
    return window[store].getItem(key);
  } catch {
    return null;
  }
};
const keep = (store: "localStorage" | "sessionStorage", key: string, value: string | null) => {
  try {
    if (value === null) window[store].removeItem(key);
    else window[store].setItem(key, value);
  } catch {
    /* storage blocked: only for now, then */
  }
};

/** Never so wide that the page beside it is squeezed. */
export function fitWidth(want: number, screen: number): number {
  return Math.round(Math.max(NARROWEST, Math.min(want, WIDEST, screen * 0.5)));
}

interface AskState {
  open: boolean;
  /** How wide the person made it (a computer). */
  width: number;
  /** Pulled up to full height (a phone). */
  tall: boolean;
  /** Waiting to be taken by the panel. */
  seeds: AskSeed[];
  /** The page they took off "Looking at" (`keyOf`), until another one opens. */
  taken: string | null;
  setOpen: (open: boolean) => void;
  setWidth: (width: number, save?: boolean) => void;
  setTall: (tall: boolean) => void;
  take: () => AskSeed | null;
  takeOff: (key: string | null) => void;
}

const wasWide = Number(read("localStorage", WIDTH));

export const useAsk = create<AskState>((set, get) => ({
  open: read("sessionStorage", OPEN) === "1" && !window.matchMedia?.("(max-width: 768px)").matches,
  width: wasWide >= NARROWEST && wasWide <= WIDEST ? wasWide : USUAL,
  tall: false,
  seeds: [],
  taken: null,
  setOpen: (open) => {
    keep("sessionStorage", OPEN, open ? "1" : null);
    set(open ? { open } : { open, tall: false });
  },
  setWidth: (width, save = true) => {
    if (save) keep("localStorage", WIDTH, String(width));
    set({ width });
  },
  setTall: (tall) => set({ tall }),
  take: () => {
    const [first, ...rest] = get().seeds;
    if (!first) return null;
    set({ seeds: rest });
    return first;
  },
  takeOff: (taken) => set({ taken }),
}));

/** Open the panel beside this page, with something to ask if there is.
 *
 *    ask()                                       open it, ready to type
 *    ask({ text: "What's due today?" })          ask that at once
 *    ask({ text: "Add ", send: false })          put it in the box
 */
export function ask(seed?: Partial<AskSeed>): void {
  const { setOpen } = useAsk.getState();
  // Also when it is open already: the box gets the keyboard.
  const next: AskSeed = { text: "", ...seed };
  useAsk.setState((s) => ({ seeds: [...s.seeds, next] }));
  setOpen(true);
}

/** Things in an open page the panel may have changed: they look again. */
const CHANGED = "promptly:ask-changed";
export interface AskChange {
  /** The chat tool that did it. */
  tool: string;
  /** The app file it changed, if it was one. */
  item?: string;
}
export const sayChanged = (change: AskChange) => window.dispatchEvent(new CustomEvent<AskChange>(CHANGED, { detail: change }));
export function onAskChanged(fn: (change: AskChange) => void): () => void {
  const on = (e: Event) => fn((e as CustomEvent<AskChange>).detail);
  window.addEventListener(CHANGED, on);
  return () => window.removeEventListener(CHANGED, on);
}
