import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { Home } from "@/api/home";
import { Board, type BoardTile } from "@/components/board/Board";
import { Button } from "@/components/shared/Button";
import { Skeleton } from "@/components/shared/Skeleton";

import { useAutomations } from "../automations/useAutomations";
import { CardShows, type Card as Shown } from "../CardShows";
import { insideTemp, showsOf } from "../shows";
import { AddWidgetSheet } from "./AddWidgetSheet";
import { HomeCard, sizeFor } from "./cards";
import { added, arranged, cardsOf, changed, find, gone, MAX_WIDGETS, nameOf, putBack, roomsOf, savedOf, takenOff, takenOut, type Widget } from "./layout";
import { Customising } from "./RoomCard";
import type { HomeLayout } from "./useLayout";

/**
 * The home's page: its cards on the same grid as Today's (``components/board``).
 *
 * Until somebody changes it, it is worked out from what the home has. In
 * Customise a card goes where it is dragged, each corner makes it larger or
 * smaller, its minus takes it off, and a press says what it shows. Every
 * change is kept at once, for this person in this home, for this kind of
 * screen (``useLayout``).
 */

/** They come in one after the other the first time, not on every way back. */
let shownBefore = false;

export function HomeBoard({ home, layout, editing, onMax }: { home: Home; layout: HomeLayout; editing: boolean; onMax: (px: number) => void }) {
  const { widgets, change } = layout;
  const autos = useAutomations(home);
  const [first] = useState(() => !shownBefore);
  useEffect(() => void (shownBefore = true), []);
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Widget | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);

  const rooms = useMemo(() => new Set(roomsOf(home).map((r) => r.id)), [home]);
  // A room with nothing in it (yet, or any more) shows nothing; nor do automations to who has none and can't make any.
  const cards = cardsOf(home, widgets).filter(({ w }) => gone(home, w) || !((w.type === "room" && !rooms.has(w.area ?? "")) || (w.type === "automations" && autos.ready && autos.list.length === 0 && !autos.canEdit)));
  const tiles = cards.map(({ w }): BoardTile => {
    const { limits, ...at } = sizeFor(home, w, autos);
    return { key: w.id, label: nameOf(home, w), ...at, limits, body: (room) => <HomeCard home={home} w={w} size={room} onRemove={() => change(takenOff(home, widgets, w.id))} /> };
  });

  const last = useRef(layout.undo);
  last.current = layout.undo;
  useEffect(() => {
    if (!editing) return;
    const press = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "z" || (e.target as HTMLElement).closest("input, textarea")) return;
      e.preventDefault();
      last.current();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [editing]);

  /** Pressed in Customise: what this one shows, and which. */
  const ask = (id: string) => {
    const w = cards.find((c) => c.w.id === id)?.w;
    if (!w || gone(home, w)) return;
    if (w.type === "room" && w.area) setShown({ room: w.area, w });
    else if (w.type === "lights" || w.type === "doors") setShown({ top: true, w });
    else if (w.type === "group" || (w.type === "scenes" && w.items?.length)) {
      setChanging(w);
      setAdding(true);
    } else setShown({ own: w, w });
  };
  /** Changing one that came with the rooms makes it a card of its own first. */
  const own = (w: Widget) => (widgets.some((x) => x.id === w.id) ? widgets : [...widgets.filter((x) => x.type !== "rest"), w, ...widgets.filter((x) => x.type === "rest")]);

  // Not the page as it comes and then the person's own a moment later: wait for theirs.
  if (!layout.ready) return <div className="grid grid-cols-2 gap-3.5 pt-1 md:grid-cols-4" aria-hidden>{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-[154px] !rounded-[24px]" />)}</div>;
  return (
    <Customising.Provider value={editing}>
      {editing && <Tray home={home} layout={layout} onAdd={() => { setChanging(null); setAdding(true); }} onTop={() => setShown({ top: true })} />}
      <Board name="home" exact tiles={tiles} wide={() => undefined} saved={savedOf(widgets)} editing={editing} first={first} onMax={onMax} onGrid={(screen, grid) => change(arranged(home, widgets, screen, grid))} onRemove={(id) => change(takenOff(home, widgets, id))} onPick={ask} />
      {cards.length === 0 && home.entities.length > 0 && <p className="hm-muted mt-6 text-center">{editing ? "Nothing on your page yet. Add a card." : "Your page has nothing on it. Customise brings its cards back."}</p>}
      <AddWidgetSheet
        open={adding}
        title="Add a card"
        home={home}
        widgets={cards.map((c) => c.w)}
        editing={changing}
        full={widgets.length >= MAX_WIDGETS}
        onClose={() => setAdding(false)}
        onAdd={(w) => change(added(widgets, w))}
        onTakeOff={(id) => change(takenOff(home, widgets, id))}
        onChange={(id, to) => change(changed(widgets, id, to))}
      />
      <CardShows home={home} card={shown} onClose={() => setShown(null)} onOwn={(id, key) => {
        const w = cards.find((c) => c.w.id === id)?.w;
        if (w) change(changed(own(w), id, { key, title: find(home, key)?.name }));
      }} />
    </Customising.Provider>
  );
}

/** Over the page in Customise: more cards, the ones that were taken off, and the page as it came. */
function Tray({ home, layout, onAdd, onTop }: { home: Home; layout: HomeLayout; onAdd: () => void; onTop: () => void }) {
  const { widgets, change } = layout;
  const off = takenOut(home, widgets);
  const several = showsOf(home).several.includes("temp");
  const inside = insideTemp(home);
  return (
    <section aria-label="Customise this page" className="motion-rise-in mx-auto mb-6 mt-1 w-full max-w-[1158px] rounded-[18px] border border-[var(--border)] bg-[var(--card)] px-4 py-3.5">
      <p className="text-sm text-[var(--text-muted)]">
        <span className="[@media(pointer:coarse)]:hidden">Drag a card to move it, a corner to change its size, and press it to choose what it shows.</span>
        <span className="hidden [@media(pointer:coarse)]:inline">Hold a card to move it, pull a corner to change its size, and tap it to choose what it shows.</span> Only you see this layout; phones and computers each keep their own.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Add a card">
        <button type="button" className="ui-chip" onClick={onAdd}><Plus className="h-3.5 w-3.5" aria-hidden />Add a card</button>
        {off.map((o) => <button key={o.ref} type="button" className="ui-chip" aria-label={`Put ${o.name} back`} onClick={() => change(putBack(widgets, o.ref))}><Plus className="h-3.5 w-3.5" aria-hidden />{o.name}</button>)}
      </div>
      <div className="-ml-2 mt-2 flex flex-wrap gap-x-1">
        <Button size="sm" variant="ghost" onClick={onTop}>
          The line at the top{several ? ": choose a sensor" : inside && !inside.silent ? `: ${inside.says}` : ""}
        </Button>
        {layout.own && <Button size="sm" variant="ghost" onClick={() => change(null)}>Put it back as it came</Button>}
      </div>
    </section>
  );
}
