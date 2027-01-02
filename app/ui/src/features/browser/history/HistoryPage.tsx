import { ArrowUpRight, Copy, Ellipsis, Search, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, ConfirmDialog, ContextMenu, IconButton, Spinner, toast, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import { shellError, type PpWebState } from "@/lib/shell";
import { held } from "@/lib/keys/chords";
import { Fav } from "../Fav";
import { siteOf, web } from "../store";
import { history, type Line, type Span } from "./api";
import { byDay, type Visit } from "./days";
import { openClear, useHistory } from "./open";
import { pieces, spoken, wordsOf } from "./suggest";

const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const plain = (url: string) => siteOf(url).replace(/^www\./, "");

/** The History page, in the place of the pages. */
export function HistoryPage({ state }: { state: PpWebState }) {
  const open = useHistory((s) => s.open);
  const at = `${state.active} ${state.panel ?? ""}`;
  const was = useRef(at);
  // Another tab was chosen, or the vault opened: that is what they want to see.
  useEffect(() => {
    if (was.current !== at) useHistory.setState({ open: false });
    was.current = at;
  }, [at]);
  return open ? <Page /> : null;
}

function Page() {
  const cleared = useHistory((s) => s.cleared);
  const [text, setText] = useState("");
  const [lines, setLines] = useState<Line[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<ReadonlyMap<string, Span>>(new Map());
  const [menu, setMenu] = useState<Visit | null>(null);
  const [site, setSite] = useState<string | null>(null);
  const asked = useRef(0);
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async (what: string, before?: Line) => {
    const mine = ++asked.current;
    try {
      const r = (await history({ do: "list", text: what, before: before && [before.at, before.page] })) as { more: boolean; lines: Line[] } | null;
      if (mine !== asked.current) return;
      setLines((had) => (before ? [...(had ?? []), ...(r?.lines ?? [])] : (r?.lines ?? [])));
      setMore(r?.more ?? false);
      setError("");
    } catch (e) {
      if (mine === asked.current) setError(shellError(e));
    }
  }, []);
  useEffect(() => {
    // Nothing is removed that is not in sight.
    setChosen(new Map());
    void load(text);
  }, [load, text, cleared]);

  const last = lines?.[lines.length - 1];
  useEffect(() => {
    if (!more || !last || !end.current) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void load(text, last), { rootMargin: "600px" });
    seen.observe(end.current);
    return () => seen.disconnect();
  }, [more, last, load, text]);

  const days = useMemo(() => byDay(lines ?? [], Date.now()), [lines]);
  const words = wordsOf(text);
  const close = () => useHistory.setState({ open: false });

  const run = async (call: { do: "remove"; spans: Span[] } | { do: "remove-site"; site: string }, stays: (l: Line) => boolean) => {
    await history(call);
    setLines((had) => had?.filter(stays) ?? null);
    setChosen(new Map());
  };
  const remove = (spans: Span[]) =>
    void run({ do: "remove", spans }, (l) => !spans.some((s) => s.page === l.page && l.at >= s.from && l.at < s.to)).catch((e) => toast.error(shellError(e)));
  const choose = (v: Visit, on: boolean) =>
    setChosen((had) => {
      const next = new Map(had);
      if (on) next.set(v.key, v.span);
      else next.delete(v.key);
      return next;
    });
  const go = (v: Visit, behind: boolean) => {
    void web(behind ? "new" : "go", behind ? { text: v.url, back: true } : { text: v.url });
    if (!behind) close();
  };

  const items: MenuEntry[] = menu
    ? [
        { label: "Open in a new tab", icon: <ArrowUpRight />, onSelect: () => (void web("new", { text: menu.url }), close()) },
        { label: "Copy the address", icon: <Copy />, onSelect: () => void navigator.clipboard.writeText(menu.url) },
        { label: `Only ${plain(menu.url)}`, icon: <Search />, onSelect: () => setText(plain(menu.url)) },
        {},
        { label: "Remove", icon: <X />, onSelect: () => remove([menu.span]) },
        { label: `Remove everything from ${plain(menu.url)}`, icon: <Trash2 />, danger: true, onSelect: () => setSite(plain(menu.url)) },
      ]
    : [];

  return (
    <section
      className="hist"
      data-over
      aria-label="History"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        if (chosen.size) setChosen(new Map());
        else if (text) setText("");
        else close();
      }}
    >
      <header>
        <h1>History</h1>
        <label className="find">
          <Search className="i" />
          <input autoFocus aria-label="Search your history" placeholder="Search your history" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
        </label>
        <Button variant="secondary" onClick={openClear}>
          Clear browsing data
        </Button>
        <IconButton label="Close" icon={<X />} onClick={close} />
      </header>
      <ContextMenu items={items}>
        <div className="days">
          {error ? (
            <p role="alert" className="none">
              {error}
            </p>
          ) : !lines ? (
            <p className="none">
              <Spinner size="sm" label="Loading" />
            </p>
          ) : !days.length ? (
            <p className="none">{text ? "Nothing in your history matches that." : "Pages you visit show up here. They are kept on this computer."}</p>
          ) : null}
          {days.map((d) => (
            <section key={d.from} aria-label={d.name}>
              <h2>{d.name}</h2>
              <ul>
                {d.visits.map((v) => {
                  const address = spoken(v.url);
                  const title = v.title || address;
                  return (
                    <li key={v.key} className={cn(chosen.has(v.key) && "on")} onContextMenu={() => setMenu(v)}>
                      <Checkbox checked={chosen.has(v.key)} onChange={(on) => choose(v, on)} aria-label={`Select ${title}`} />
                      <time dateTime={new Date(v.at).toISOString()}>{time.format(v.at)}</time>
                      <button type="button" className="go" data-mark title={v.url} onClick={(e) => go(v, held(e))} onAuxClick={(e) => e.button === 1 && go(v, true)}>
                        <Fav url={v.url} />
                        <span className="n">
                          <Marked text={title} words={words} />
                        </span>
                        {address !== title ? (
                          <span className="where">
                            <Marked text={address} words={words} />
                          </span>
                        ) : null}
                        {v.times > 1 ? <span className="times">{v.times} times</span> : null}
                      </button>
                      <button
                        type="button"
                        className="ib"
                        title="More"
                        aria-label={`More for ${title}`}
                        onClick={(e) => {
                          const r = e.currentTarget.getBoundingClientRect();
                          e.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left, clientY: r.bottom + 4 }));
                        }}
                      >
                        <Ellipsis className="i" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          <div ref={end} className="end" />
        </div>
      </ContextMenu>
      {chosen.size ? (
        <div className="picks" role="status">
          <span>{chosen.size === 1 ? "1 selected" : `${chosen.size} selected`}</span>
          <Button variant="ghost" onClick={() => setChosen(new Map())}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => remove([...chosen.values()])}>
            Remove
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={site !== null}
        onOpenChange={(o) => !o && setSite(null)}
        title={`Remove everything from ${site}?`}
        description="Every visit to this site goes from your history. This cannot be undone. You stay signed in there."
        confirmLabel="Remove"
        destructive
        onConfirm={() => run({ do: "remove-site", site: site! }, (l) => plain(l.url) !== site)}
      />
    </section>
  );
}

const Marked = ({ text, words }: { text: string; words: string[] }) => <>{pieces(text, words).map((p, i) => (p.hit ? <b key={i}>{p.text}</b> : p.text))}</>;
