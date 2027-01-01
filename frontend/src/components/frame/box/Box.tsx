import { useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, ChevronDown, Globe, ListPlus, Loader2, Mic, Plus, Search, Sparkles, SquarePen, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import type { TodayData } from "@/api/today";
import { ask } from "@/components/ask/state";
import { usePaletteActions, type PaletteAction } from "@/components/chat/usePaletteActions";
import { openFile } from "@/components/files/helpers";
import { Chip } from "@/components/shared/Chip";
import { IconButton } from "@/components/shared/IconButton";
import { Mark } from "@/components/shared/Mark";
import { RecentMark, recentWords, useRecents } from "@/components/today/recents";
import { useIsMobile } from "@/hooks/useIsMobile";
import { APP_COLOURS } from "@/items/appColours";
import { useAllApps } from "@/items/navApps";
import { cursorFor, step, type PalettePick } from "@/lib/paletteCursor";
import { useAuthStore } from "@/store/authStore";
import { useUIStore } from "@/store/uiStore";
import { cn } from "@/utils/cn";

import { Rise } from "../Rise";
import { askInChat } from "./ask";
import { DateFilter } from "./DateFilter";
import type { DateRange } from "./dates";
import { useFound } from "./found";
import { firstOf, mineOf } from "./mine";
import { asks, placesFor } from "./places";
import "./box.css";

/**
 * The one box: find, ask or do. It rises out of the dock (Ctrl+K anywhere).
 *
 * Empty: what to go on with, and what to make. With words in it, from the top:
 * what you told it to do, where it can take you, what of yours it found, what
 * the words might also mean, and always last: ask.
 *
 * Enter does what is selected. That is the command you said, or the thing that
 * is called what you typed; else it asks. So a question is always asked, and
 * "cal" opens Calendar. While it still looks, Enter waits for what it finds.
 *
 * What is found is only shown here. It is never sent along with a question.
 */
interface Row {
  key: string;
  group: string;
  lead: ReactNode;
  title: ReactNode;
  second?: ReactNode;
  end?: ReactNode;
  done?: boolean;
  /** An address: opens in a new tab with Ctrl or the middle button too. */
  to?: string;
  /** Else what it does; true when the box may close. */
  run?: () => boolean | void | Promise<boolean | void>;
  target?: PaletteAction["target"];
}

export function Box({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Rise open={open} onClose={onClose} label="Ask or find anything" from="pill">
      {open && <Inside close={onClose} />}
    </Rise>
  );
}

const plain = (icon: ReactNode) => <span className="bx-icon">{icon}</span>;
const ofAction = (a: PaletteAction, group: string): Row => ({ key: a.key, group, lead: plain(a.icon), title: a.title, second: a.detail, run: a.run, target: a.target });

function Inside({ close }: { close: () => void }) {
  const go = useNavigate();
  const phone = useIsMobile();
  const list = useId();
  const [query, setQuery] = useState(() => useUIStore.getState().boxText);
  const [dates, setDates] = useState<DateRange | null>(null);
  const [whole, setWhole] = useState(false);
  const [pick, setPick] = useState<PalettePick | null>(null);
  const [doing, setDoing] = useState<string | null>(null);
  const [wait, setWait] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  // The keyboard at once, behind what was typed already.
  useLayoutEffect(() => {
    const el = input.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const q = query.trim();

  const admin = useAuthStore((s) => s.user?.role === "admin");
  const { all: apps } = useAllApps();
  const { data: recents } = useRecents();
  const { top, sure, more, cycleTarget } = usePaletteActions(query, { navigate: go, setQuery });
  const { found, busy, error } = useFound(query, dates);
  const places = useMemo(() => (dates ? [] : placesFor(query, apps, admin)), [query, apps, admin, dates]);
  const mine = useMemo(() => {
    const all = mineOf(found, q);
    // The app is in "Open" already: its only file is the same thing once more.
    const same = all.filter((m) => m.file && places.some((p) => p.app && p.name === m.title));
    return same.length === 1 ? all.filter((m) => m !== same[0]) : all;
  }, [found, q, places]);

  useEffect(() => setWhole(false), [q, dates]);

  const { rows, first } = useMemo(() => {
    const rows: Row[] = [];
    let first = -1;
    const prefer = () => {
      if (first < 0) first = rows.length;
    };
    if (!q && !dates) {
      // A computer has its own button for it, in the dock.
      if (phone) rows.push({ key: "ask-beside", group: "Go on with", lead: plain(<Sparkles />), title: "Ask", second: "Beside this page, where you left off", run: () => ask() });
      for (const e of (recents ?? []).slice(0, 3)) rows.push({ key: `recent-${e.kind}-${e.id}`, group: "Go on with", lead: <RecentMark e={e} size={28} />, title: e.title, second: recentWords(e), to: e.url });
      rows.push(
        { key: "new-event", group: "New", lead: plain(<CalendarPlus />), title: "New event", run: () => (setQuery("new event "), false) },
        { key: "new-task", group: "New", lead: plain(<ListPlus />), title: "New task", run: () => (setQuery("add task "), false) },
        { key: "new-chat", group: "New", lead: plain(<SquarePen />), title: "New chat", to: "/chat?new=1" },
        { key: "new-more", group: "New", lead: plain(<Plus />), title: "Something else", run: () => (setQuery("new"), false) },
      );
      return { rows, first: 0 };
    }
    if (!dates) {
      if (sure) prefer();
      rows.push(...top.map((a) => ofAction(a, "Do")));
      if (places.length && !asks(q)) prefer();
      for (const p of places) {
        const Icon = p.icon;
        rows.push({
          key: `place-${p.to}`,
          group: "Open",
          lead: p.app ? <Mark icon={p.app.glyph} colour={APP_COLOURS[p.app.id]} size={28} /> : Icon ? plain(<Icon />) : null,
          title: p.name,
          second: p.second,
          to: p.to,
        });
      }
    }
    const shown = whole || dates ? mine : firstOf(mine, 6);
    for (const m of shown) {
      if (m.named && !asks(q)) prefer();
      const file = m.file;
      rows.push({
        ...m,
        group: whole ? m.group : dates ? `Ask, ${dates.label}` : "Yours",
        run: file && (() => void (openFile(file, go) || go(`/files/f/${file.id}`))),
      });
    }
    if (shown.length < mine.length) rows.push({ key: "whole", group: "Yours", lead: plain(<ChevronDown />), title: `Show all ${mine.length}`, run: () => (setWhole(true), false) });
    if (!q) return { rows, first };
    if (!dates) rows.push(...more.map((a) => ofAction(a, a.key.startsWith("do-") ? "Did you mean" : "Make or find")));
    if (first < 0) first = rows.length;
    rows.push(
      { key: "ask", group: "Ask", lead: plain(<Sparkles />), title: `Ask “${q}”`, run: () => askInChat(q, go) },
      { key: "web", group: "Ask", lead: plain(<Globe />), title: "Search the web", run: () => askInChat(q, go, true) },
    );
    return { rows, first };
  }, [q, dates, recents, top, sure, more, places, mine, whole, go, phone]);

  const keys = useMemo(() => rows.map((r) => r.key), [rows]);
  const cursor = cursorFor(pick, query, keys, first);
  const at = rows[cursor];
  const idOf = (i: number) => `${list}-${i}`;

  const act = async (r: Row | undefined) => {
    if (!r || doing) return;
    if (r.to && !r.run) {
      close();
      go(r.to);
      return;
    }
    setDoing(r.key);
    try {
      if ((await r.run?.()) === false) input.current?.focus();
      else close();
    } finally {
      setDoing(null);
    }
  };

  // Enter while it still looks: as soon as it knows, or after a moment.
  const latest = useRef(act);
  const target = useRef(at);
  useEffect(() => {
    latest.current = act;
    target.current = at;
  });
  useEffect(() => {
    if (wait === null) return;
    if (wait !== query) return setWait(null);
    const now = () => {
      setWait(null);
      void latest.current(target.current);
    };
    if (!busy) return now();
    const t = window.setTimeout(now, 1200);
    return () => window.clearTimeout(t);
  }, [wait, busy, query]);

  const move = (by: 1 | -1) => {
    const key = step(cursor, by, keys);
    if (key) setPick({ query, key });
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Tab" && at?.target && cycleTarget(e.shiftKey ? -1 : 1)) {
      // On a task or an expense: into which list.
      e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const picked = pick?.query === query;
      if (busy && q && !picked && !sure && !places.length && !asks(q)) setWait(query);
      else void act(at);
    }
  };
  useEffect(() => {
    if (cursor >= 0) scroll.current?.querySelector(`#${CSS.escape(idOf(cursor))}`)?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor, keys]);

  const groups: { name: string; rows: { r: Row; i: number }[] }[] = [];
  rows.forEach((r, i) => {
    const last = groups[groups.length - 1];
    if (last?.name === r.group) last.rows.push({ r, i });
    else groups.push({ name: r.group, rows: [{ r, i }] });
  });
  const none = !busy && !!q && !mine.length && !places.length && !top.length;

  return (
    <>
      <div ref={scroll} id={list} role="listbox" aria-label={q ? "Found" : "To begin with"} className="bx-list promptly-scroll">
        {error && (
          <p role="alert" className="bx-say">
            {error}
          </p>
        )}
        {dates && !q && !busy && !mine.length && <p className="bx-say">No chats then.</p>}
        {groups.map((g) => (
          <div key={g.name} role="group" aria-label={g.name} data-last={g.name === "Ask" || undefined} className="bx-group">
            {g.name !== "Ask" && (
              <div aria-hidden className="bx-head">
                {g.name}
              </div>
            )}
            {g.rows.map(({ r, i }) => (
              <Line key={r.key} id={idOf(i)} r={r} on={i === cursor} busy={doing === r.key} onPoint={() => setPick({ query, key: r.key })} onAct={() => void act(r)} onCycle={() => cycleTarget(1)} />
            ))}
          </div>
        ))}
      </div>
      <p className="sr-only" role="status">
        {q && !busy ? (none ? "Nothing of yours is called that. Press Enter to ask." : `${mine.length + places.length} found`) : ""}
      </p>
      {!q && !dates && <Ideas most={phone ? 2 : 3} onPick={(text) => (close(), askInChat(text, go))} />}
      {dates && (
        <div className="bx-ideas">
          <Chip active onClick={() => setDates(null)} icon={<X className="h-3.5 w-3.5" aria-hidden />}>
            {dates.label}
          </Chip>
        </div>
      )}
      <div className="bx-in">
        {busy && q ? <Loader2 className="bx-busy" aria-hidden /> : <Search aria-hidden />}
        <input
          ref={input}
          data-autofocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
          role="combobox"
          aria-label="Ask or find anything"
          aria-expanded
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={cursor >= 0 ? idOf(cursor) : undefined}
          placeholder="Ask or find anything"
          enterKeyHint="go"
          autoComplete="off"
          spellCheck={false}
        />
        <DateFilter value={dates} onChange={setDates} />
        <IconButton label="Talk to Promptly" icon={Mic} shortcut="Ctrl+Shift+Space" onClick={() => (close(), go("/chat?talk=1"))} />
      </div>
    </>
  );
}

function Line({ id, r, on, busy, onPoint, onAct, onCycle }: { id: string; r: Row; on: boolean; busy: boolean; onPoint: () => void; onAct: () => void; onCycle: () => void }) {
  const inside = (
    <>
      {r.lead}
      <span className="bx-words" data-done={r.done || undefined}>
        <span>{r.title}</span>
        {r.second && <span className="bx-second">{r.second}</span>}
      </span>
      {r.target && (
        <span
          className={cn("bx-target", r.target.count > 1 && "cursor-pointer")}
          title={r.target.count > 1 ? "Tab puts it in another one" : undefined}
          onClick={(e) => {
            if (r.target!.count < 2) return;
            e.preventDefault();
            e.stopPropagation();
            onCycle();
          }}
        >
          in {r.target.label}
        </span>
      )}
      {busy ? <Loader2 className="bx-busy" aria-label="Working" /> : r.end && <span className="bx-end">{r.end}</span>}
    </>
  );
  const own = {
    id,
    role: "option",
    "aria-selected": on,
    tabIndex: -1,
    className: "bx-row",
    // The pointer selects only when it moves: rows also come under it by themselves.
    onPointerMove: () => on || onPoint(),
    onMouseDown: (e: MouseEvent) => e.preventDefault(),
  } as const;
  if (r.to && !r.run)
    return (
      <a
        {...own}
        href={r.to}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          onAct();
        }}
      >
        {inside}
      </a>
    );
  return (
    <div {...own} onClick={onAct}>
      {inside}
    </div>
  );
}

/** A few things to ask, from the day as the board knows it. */
function Ideas({ most, onPick }: { most: number; onPick: (text: string) => void }) {
  const qc = useQueryClient();
  const ideas = useMemo(() => {
    const day = qc.getQueryData<TodayData>(["today"]);
    const next = day?.sections.events?.events.find((e) => !e.all_day && e.location && new Date(e.start).getTime() > Date.now());
    return ["What matters today?", next ? `When do I leave for ${next.title}?` : "Plan my week with me", new Date().getHours() < 20 ? "What can I cook tonight?" : "What's on tomorrow?"];
  }, [qc]);
  return (
    <div className="bx-ideas">
      {ideas.slice(0, most).map((text) => (
        <Chip key={text} onClick={() => onPick(text)}>
          {text}
        </Chip>
      ))}
    </div>
  );
}
