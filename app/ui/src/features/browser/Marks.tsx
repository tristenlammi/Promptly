import { ChevronRight, Folder } from "lucide-react";
import { DropdownMenu, type MenuEntry } from "@/components/ui";
import type { PpBookmark } from "@/lib/shell";
import { Fav } from "./Fav";
import { useWebStore, web } from "./store";

const go = (b: PpBookmark) => void web("go", { text: b.url });

const entries = (list: PpBookmark[]): MenuEntry[] =>
  list.length
    ? list.map((b) => (b.url ? { label: b.title || b.url, icon: <Fav url={b.url} />, onSelect: () => go(b) } : { label: b.title, icon: <Folder />, items: entries(b.children ?? []) }))
    : [{ label: "Nothing in this folder", disabled: true }];

/** What the bar shows: its own bookmarks, then the other places that have any. */
export function useTopMarks(): PpBookmark[] {
  const [bar, ...others] = useWebStore((s) => s.marks);
  return [...(bar?.children ?? []), ...others.filter((r) => r.children?.length)];
}

export function Marks() {
  const list = useTopMarks();
  return (
    <nav className="marks" aria-label="Bookmarks">
      {list.map((b) => (
        <Mark key={b.id} mark={b} />
      ))}
      {list.length ? null : <span className="hint">Press the star to keep a page here. Unlock Passwords to bring in the bookmarks you have.</span>}
    </nav>
  );
}

/** The same bookmarks from top to bottom, for the layout that has everything at the side. */
export function Shelf() {
  const list = useTopMarks();
  if (!list.length) return null;
  return (
    <nav className="shelf" aria-label="Bookmarks">
      {list.map((b) => (
        <div key={b.id} className="t">
          <Mark mark={b} tall />
        </div>
      ))}
    </nav>
  );
}

function Mark({ mark, tall = false }: { mark: PpBookmark; tall?: boolean }) {
  const name = mark.title || mark.url;
  if (mark.url)
    return (
      <button type="button" title={`${mark.title}\n${mark.url}`} onClick={() => go(mark)} onAuxClick={(e) => e.button === 1 && void web("new", { text: mark.url, back: true })}>
        <Fav url={mark.url} />
        <span className="n">{name}</span>
      </button>
    );
  return (
    <DropdownMenu
      align="start"
      side={tall ? "right" : "bottom"}
      items={entries(mark.children ?? [])}
      trigger={
        <button type="button" title={mark.title}>
          <Folder className="i" />
          <span className="n">{name}</span>
          {tall ? <ChevronRight className="i more" /> : null}
        </button>
      }
    />
  );
}
