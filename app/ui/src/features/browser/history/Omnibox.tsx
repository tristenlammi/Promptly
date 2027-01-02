import { ArrowUpRight, Clock, FileText, Globe, Search, Star, StickyNote, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/cn";
import { Fav } from "../Fav";
import { flat, useWebStore, web } from "../store";
import { getShell } from "@/lib/shell";
import { held } from "@/lib/keys/chords";
import { history, type Answer } from "./api";
import { askable, complete, fold, MOST, pieces, spoken, suggest, withOwn, wordsOf, type Completion, type Suggestion } from "./suggest";

const ROW = 38;
const EDGE = 6;
/** Always as high as the longest list: the part of the window that is the app's changes only when
 *  the list opens and closes, not with every key (`lay.ts`). */
const HEIGHT = MOST * ROW + 2 * EDGE;

interface View {
  /** What was typed when this was found. */
  text: string;
  list: Suggestion[];
}

const NOTHING: View = { text: "", list: [] };

/**
 * A box to type an address or a search in, and what it offers. Nothing that is typed goes to the
 * web before Enter: it comes from the tabs, the bookmarks and the history, and for notes and files
 * from the person's own Promptly server, which is asked for words but never for an address.
 */
export function Omnibox({
  tab,
  start = "",
  again = 0,
  anchor,
  onLeave,
}: {
  /** Where it opens what is chosen. */
  tab: number | null;
  /** What it says at first, selected. */
  start?: string;
  /** Counts up when the box is asked for once more. */
  again?: number;
  /** What the list hangs under. */
  anchor: React.RefObject<HTMLElement | null>;
  /** Done with: `back` when the page should have the keys again. */
  onLeave?: (back: boolean) => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  const id = useId();
  const [text, setText] = useState(start);
  const [filled, setFilled] = useState<Completion | null>(null);
  const [view, setView] = useState<View>(NOTHING);
  const [open, setOpen] = useState(false);
  /** The chosen line; -1 is the box itself, when the list was opened with nothing typed. */
  const [picked, setPicked] = useState(0);
  /** Opened with nothing typed: it shows what is used most. */
  const [browsing, setBrowsing] = useState(false);
  /** "Switch to this tab" of the first line is chosen, and not the line. */
  const [chip, setChip] = useState(false);

  const latest = useRef({ text, fill: false, busy: false, asked: null as null | { text: string; fill: boolean }, picked: 0 });
  latest.current.text = text;
  latest.current.picked = picked;

  /** Finds what fits. One question at a time: of what is typed meanwhile only the last is asked. */
  const look = useCallback((what: string, fill: boolean) => {
    const l = latest.current;
    l.asked = { text: what, fill };
    if (l.busy) return;
    l.busy = true;
    void (async () => {
      while (l.asked) {
        const { text: asked, fill: may } = l.asked;
        l.asked = null;
        let answer: Answer | null = null;
        try {
          answer = (await history({ do: "suggest", text: asked })) as Answer | null;
        } catch {
          // The box works without: the shell knows an address from a search by itself.
        }
        if (l.asked) continue;
        if (!answer) {
          setView(NOTHING);
          setFilled(null);
          continue;
        }
        const { state, marks, look: own } = useWebStore.getState();
        const all = flat(marks);
        const rest = may ? complete(asked, answer.starts, all) : null;
        setFilled(rest);
        setView({ text: asked, list: suggest(asked, answer, { tabs: state?.tabs ?? [], active: tab, marks: all, apps: own.apps, server: state?.server ?? null }, rest) });
      }
      l.busy = false;
    })();
  }, [tab]);

  useEffect(() => void history({ do: "warm" }).catch(() => undefined), []);
  useEffect(() => box.current?.select(), [again]);

  const mine = useWebStore((s) => s.look.own && !!s.state?.server && !window.__PP_PRIVATE__);
  const [own, setOwn] = useState<{ text: string; list: Suggestion[] }>({ text: "", list: [] });
  const typed = open && !browsing ? text.trim() : "";
  useEffect(() => {
    if (!mine || !askable(typed)) return setOwn((had) => (had.list.length ? { text: "", list: [] } : had));
    let here = true;
    const due = setTimeout(() => {
      // Without an answer the list is as it was: nobody waits for this.
      void Promise.resolve(getShell()?.web?.("keep", { call: { kind: "find", text: typed } }))
        .then((found) => {
          if (!here || !Array.isArray(found)) return;
          const list = (found as { kind: "note" | "file"; title: string; where: string; url: string }[]).map((f): Suggestion => ({ key: `own ${f.url}`, kind: f.kind, title: f.title, url: f.url, fill: f.title, where: f.where }));
          // Never under the line that is being chosen.
          setOwn((had) => (latest.current.picked > 0 ? had : { text: typed, list }));
        })
        .catch(() => undefined);
    }, 220);
    return () => {
      here = false;
      clearTimeout(due);
    };
  }, [mine, typed]);

  const list = !browsing && own.list.length && typed.startsWith(own.text) ? withOwn(view.list, own.list) : view.list;
  const row = list[picked];
  const shown = open && list.length > 0;
  const moved = shown && row && (picked > 0 || (browsing && picked === 0));
  const value = moved ? row.fill : text + (filled?.rest ?? "");

  // What was filled in is selected, so that the next key takes its place.
  useLayoutEffect(() => {
    if (filled && !moved && document.activeElement === box.current) box.current?.setSelectionRange(text.length, text.length + filled.rest.length);
  }, [filled, text, moved]);

  const type = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    const how = e.nativeEvent as InputEvent;
    const fill = !how.isComposing && !how.inputType?.startsWith("delete") && e.target.selectionStart === next.length;
    // The key that was filled in already: the rest stays where it is until the answer comes.
    const whole = text + (filled?.rest ?? "");
    const same = fill && filled && !moved && next.length > text.length && fold(whole).startsWith(fold(next));
    setFilled(same ? { ...filled, rest: whole.slice(next.length) } : null);
    setText(next);
    setPicked(0);
    setChip(false);
    setBrowsing(false);
    setOpen(next.trim() !== "");
    look(next, fill);
  };

  /** Somebody clicked into what was filled in, or went to its end: then it is typed. */
  const accept = () => {
    const el = box.current;
    if (!el || !filled || moved || (el.selectionStart === text.length && el.selectionEnd === value.length)) return;
    if (el.value !== value) return;
    setText(value);
    setFilled(null);
    look(value, false);
  };

  const step = (to: number) => {
    setPicked(to);
    setChip(false);
    requestAnimationFrame(() => box.current?.setSelectionRange(box.current.value.length, box.current.value.length));
  };

  /** The whole address of the page is copied without what only says who shared it. */
  const copy = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const { selectionStart, selectionEnd } = e.currentTarget;
    const at = useWebStore.getState().state?.tabs.find((t) => t.id === tab);
    if (!at?.copy || value !== at.url || selectionStart !== 0 || selectionEnd !== value.length) return;
    e.clipboardData.setData("text/plain", at.copy);
    e.preventDefault();
  };
  /** Opens a line: here, in a new tab in front, or in one behind while the list stays. */
  const go = (s: Suggestion, where: "here" | "front" | "behind", there = s.kind === "tab") => {
    const back = where === "behind";
    if (there && s.tab !== undefined && where === "here") {
      const { state } = useWebStore.getState();
      const empty = state?.tabs.find((t) => t.id === tab && !t.url && !t.pinned);
      // A new tab that came to nothing would be left behind.
      void web("select", { id: s.tab }).then(() => empty && web("close", { id: empty.id }));
    } else if (s.kind === "app" && s.app) void web("app", { text: s.app, back });
    else {
      const args = s.kind === "search" ? { text: s.title, kind: "search" } : { text: s.url, on: true };
      void (where === "here" ? web("go", { id: tab ?? undefined, ...args }) : web("new", { ...args, back }));
    }
    if (!back) leave(false);
  };

  const leave = (back: boolean) => {
    setOpen(false);
    setFilled(null);
    onLeave?.(back);
  };

  const forget = (s: Suggestion) => {
    if (s.page === undefined) return;
    void history({ do: "remove-page", page: s.page })
      .catch(() => undefined)
      .then(() => {
        setPicked((p) => Math.max(browsing ? -1 : 0, p - 1));
        look(browsing ? "" : latest.current.text, false);
      });
  };

  const key = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const last = list.length - 1;
    const first = browsing ? -1 : 0;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!shown) {
        // Untouched it offers what is used most, otherwise what it had.
        const all = text === start || !text.trim();
        setPicked(all ? -1 : 0);
        setBrowsing(all);
        setOpen(true);
        look(all ? "" : text, false);
      } else step(e.key === "ArrowDown" ? (picked >= last ? first : picked + 1) : picked <= first ? last : picked - 1);
    } else if (e.key === "Tab" && shown && !e.ctrlKey && !e.altKey) {
      if (!e.shiftKey && row?.kind === "go" && row.tab !== undefined && !chip) {
        e.preventDefault();
        setChip(true);
      } else if (e.shiftKey ? picked > first : picked < last) {
        e.preventDefault();
        step(picked + (e.shiftKey ? -1 : 1));
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (shown) {
        setOpen(false);
        setFilled(null);
        setPicked(0);
      } else if (onLeave) leave(true);
      else setText("");
    } else if (e.key === "Delete" && e.shiftKey && shown && row?.page !== undefined && (row.kind === "history" || row.kind === "go") && (moved || filled)) {
      e.preventDefault();
      forget(row);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const where = e.altKey ? "front" : "here";
      // Faster than the answer: the shell takes it as it stands, and what was filled in as filled in.
      const current = shown && row && (moved || view.text === text);
      if (current) return go(row, where, chip || row.kind === "tab");
      const said = filled ? filled.url : text;
      if (!said.trim()) return;
      void (where === "here" ? web("go", { id: tab ?? undefined, text: said, on: true }) : web("new", { text: said, on: true }));
      leave(false);
    }
  };

  const option = (at: number) => `${id}-${at}`;
  return (
    <>
      <input
        ref={box}
        autoFocus
        role="combobox"
        aria-label="Search or type an address"
        aria-expanded={shown}
        aria-controls={shown ? `${id}-list` : undefined}
        aria-autocomplete="both"
        aria-activedescendant={shown && row ? (chip ? `${id}-chip` : option(picked)) : undefined}
        placeholder="Search or type an address"
        spellCheck={false}
        autoComplete="off"
        value={value}
        onChange={type}
        onSelect={accept}
        onKeyDown={key}
        onCopy={copy}
        onBlur={() => leave(false)}
      />
      {shown ? <List id={`${id}-list`} anchor={anchor} view={{ text: view.text, list }} picked={picked} chip={chip} option={option} chipId={`${id}-chip`} go={go} forget={forget} /> : null}
    </>
  );
}

const WHAT = { go: "", search: "", tab: "Switch to this tab", mark: "Bookmark", history: "", app: "Promptly app", note: "Notes", file: "" };
const OWN = { note: StickyNote, file: FileText };

function List({
  id,
  anchor,
  view,
  picked,
  chip,
  chipId,
  option,
  go,
  forget,
}: {
  id: string;
  anchor: React.RefObject<HTMLElement | null>;
  view: View;
  picked: number;
  chip: boolean;
  chipId: string;
  option: (at: number) => string;
  go: (s: Suggestion, where: "here" | "front" | "behind", there?: boolean) => void;
  forget: (s: Suggestion) => void;
}) {
  const [at, setAt] = useState<{ left: number; top: number; width: number; zoom: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      // On a new tab the box is as large as the pages are, and so is this.
      const zoom = r.width / (anchor.current?.offsetWidth || r.width) || 1;
      const all = window.innerWidth / zoom;
      const width = Math.min(all - 16, Math.max(r.width / zoom, 480));
      setAt({ left: Math.max(8, Math.min(r.left / zoom, all - 8 - width)), top: r.bottom / zoom + 5, width, zoom });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  if (!at) return null;
  const words = wordsOf(view.text);
  // The box keeps the keys while the list is clicked.
  const hold = (e: React.MouseEvent) => e.preventDefault();
  const press = (s: Suggestion, there?: boolean) => ({
    onMouseDown: hold,
    onClick: (e: React.MouseEvent) => go(s, held(e) ? "behind" : "here", there),
    onAuxClick: (e: React.MouseEvent) => e.button === 1 && go(s, "behind", there),
  });
  return createPortal(
    <div className="omni" data-bubble style={{ ...at, height: HEIGHT }}>
      <ul id={id} role="listbox" aria-label="Suggestions" onMouseDown={hold}>
        {view.list.map((s, i) => {
          const Own = s.kind === "note" || s.kind === "file" ? OWN[s.kind] : null;
          const address = s.kind === "search" || s.kind === "note" ? "" : s.kind === "file" ? (s.where ?? "") : spoken(s.url);
          const title = s.kind === "search" ? s.title : s.title || address;
          return (
            <li key={s.key} role="presentation" className={cn(i === picked && !chip && "on")}>
              <div id={option(i)} role="option" aria-selected={i === picked && !chip} className="row" {...press(s)}>
                {Own ? <Own className="i" /> : s.kind === "search" ? <Search className="i" /> : s.url ? <Fav url={s.url} app={s.app} /> : <Globe className="i" />}
                <span className="n">
                  {s.kind === "search" ? (
                    <>
                      <span className="what">Search the web for </span>
                      {s.title}
                    </>
                  ) : (
                    <Marked text={title} words={words} />
                  )}
                </span>
                {address && address !== title ? (
                  <span className="where">
                    <Marked text={address} words={words} />
                  </span>
                ) : null}
                {WHAT[s.kind] || s.star ? (
                  <span className="kind">
                    {s.kind === "tab" ? <ArrowUpRight className="i" /> : s.star ? <Star className="i" /> : null}
                    {s.kind === "mark" ? <span className="sr-only">Bookmark</span> : WHAT[s.kind]}
                  </span>
                ) : s.kind === "history" ? (
                  <span className="kind">
                    <Clock className="i" aria-label="Visited before" />
                  </span>
                ) : null}
              </div>
              {s.kind === "go" && s.tab !== undefined ? (
                <div id={chipId} role="option" aria-selected={i === picked && chip} className={cn("chip", i === picked && chip && "on")} {...press(s, true)}>
                  Switch to its tab
                </div>
              ) : null}
              {s.kind === "history" && s.page !== undefined ? (
                <button type="button" tabIndex={-1} aria-hidden className="x" title="Remove from history (Shift+Delete)" onMouseDown={hold} onClick={() => forget(s)}>
                  <X className="i" />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>,
    document.body,
  );
}

const Marked = ({ text, words }: { text: string; words: string[] }) => <>{pieces(text, words).map((p, i) => (p.hit ? <b key={i}>{p.text}</b> : p.text))}</>;
