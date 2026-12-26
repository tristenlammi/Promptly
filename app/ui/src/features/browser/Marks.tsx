import { Check, ChevronRight, ExternalLink, Folder, FolderOpen, FolderPlus, Pencil, Plus, Settings2, Trash2 } from "lucide-react";
import { memo, startTransition, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, ContextMenu, Dialog, Field, Input, toast, type MenuEntry } from "@/components/ui";
import { PromptlyLogo } from "@/components/Logo";
import { cn } from "@/lib/cn";
import type { PpBookmark } from "@/lib/shell";
import { APPS, appPicture } from "./apps";
import { Fav } from "./Fav";
import { edit, grabMark, openFolder, PROMPTLY, useFolders, useMarkDrag, type Aim, type Held } from "./markdrag";
import { findMark } from "./sort";
import { promptly } from "@/features/promptly/store";
import { loadMarks, setLook, useWebStore, visit, web } from "./store";

const go = (b: PpBookmark) => void (b.url && visit({ text: b.url }));
/** In a new tab, which waits behind the one in front. */
export const behind = (b: Pick<PpBookmark, "url">) => void web("new", { text: b.url, back: true });
const pages = (b: PpBookmark): PpBookmark[] => (b.url ? [b] : (b.children ?? []).flatMap(pages));

/** The bookmarks bar, then the other places that have any. */
export function useTopMarks(): { bar: PpBookmark | undefined; others: PpBookmark[] } {
  const [bar, ...others] = useWebStore((s) => s.marks);
  return { bar, others: others.filter((r) => r.children?.length) };
}

/** How far something moves aside for what is held: it closes the gap that one left, and opens a new one. */
export function shift(parent: string, at: number, held: Held | null, aim: Aim | null, size: number): number {
  if (!held) return 0;
  const gone = held.from?.parent === parent ? held.from.at : null;
  const place = gone !== null && at > gone ? at - 1 : at;
  const back = gone !== null && at > gone ? -size : 0;
  return aim?.parent === parent && place >= aim.at ? back + size : back;
}

/** How many of them are drawn at once: more than any screen shows. */
const SCREEN = 120;

/** The bookmarks of one folder, in a row or a column, that can be put in another order. A folder of
 *  thousands is there at once too: what is out of sight follows, a part at a time. */
function Sorted({ parent, list, way }: { parent: string; list: PpBookmark[]; way: "row" | "col" }) {
  const { held, aim } = useMarkDrag();
  const [drawn, setDrawn] = useState(SCREEN);
  const row = way === "row";
  useEffect(() => {
    if (drawn < list.length) startTransition(() => setDrawn(drawn + SCREEN));
  }, [drawn, list.length]);
  const size = !held ? 0 : row ? (held.from?.parent === parent ? held.width : Math.min(190, 44 + held.title.length * 6.4)) + 1 : 32;
  return (
    <>
      {list.slice(0, drawn).map((b, i) => {
        const by = b.id === held?.id ? 0 : shift(parent, i, held, aim, size);
        return <Mark key={b.id} mark={b} tall={!row} held={b.id === held?.id} into={aim?.into === b.id} style={held && by ? { transform: row ? `translateX(${by}px)` : `translateY(${by}px)` } : undefined} />;
      })}
    </>
  );
}

const sorting = (held: Held | null) => (held ? "sorting" : undefined);

export function Marks() {
  const { bar, others } = useTopMarks();
  const held = useMarkDrag((s) => s.held);
  const list = bar?.children ?? [];
  return (
    <ContextMenu items={spaceMenu(bar?.id)}>
      <nav className={cn("marks", sorting(held))} aria-label="Bookmarks" data-marks={bar?.id} data-way="row" onWheel={(e) => (e.currentTarget.scrollLeft += e.deltaY)}>
        <PromptlyFolder />
        {bar ? <Sorted parent={bar.id} list={list} way="row" /> : null}
        {others.map((b) => (
          <Root key={b.id} mark={b} />
        ))}
        {list.length ? null : <span className="hint">Press the star to keep a page here, or drag a tab onto this bar.</span>}
      </nav>
    </ContextMenu>
  );
}

/** The same bookmarks from top to bottom, for the layout that has everything at the side. */
export function Shelf() {
  const { bar, others } = useTopMarks();
  const held = useMarkDrag((s) => s.held);
  return (
    <ContextMenu items={spaceMenu(bar?.id)}>
      <nav className={cn("shelf", sorting(held))} aria-label="Bookmarks" data-marks={bar?.id} data-way="col">
        <PromptlyFolder tall />
        {bar ? <Sorted parent={bar.id} list={bar.children ?? []} way="col" /> : null}
        {others.map((b) => (
          <Root key={b.id} mark={b} tall />
        ))}
      </nav>
    </ContextMenu>
  );
}

const makeFolder = async (parent: string, at?: number) => {
  const id = await edit({ do: "folder", parent, at, title: "New folder" });
  if (id) useFolders.setState({ naming: id });
};

const spaceMenu = (parent: string | undefined): MenuEntry[] => [
  { label: "New folder", icon: <FolderPlus />, disabled: !parent, onSelect: () => void makeFolder(parent!) },
  { label: "Choose Promptly apps", icon: <Settings2 />, onSelect: () => setTimeout(() => openFolder(PROMPTLY), 80) },
];

/** What was removed can be brought back for as long as the note about it is there. */
async function remove(mark: PpBookmark) {
  const was = findMark(useWebStore.getState().marks, mark.id);
  if (!was?.parent) return;
  const parent = was.parent.id;
  await edit({ do: "remove", id: mark.id });
  const put = async (b: PpBookmark, to: string, at?: number): Promise<void> => {
    if (b.url) return void (await web("mark", { mark: { do: "add", parent: to, at, title: b.title, url: b.url } }));
    const made = await web("mark", { mark: { do: "folder", parent: to, at, title: b.title } });
    if (typeof made === "string") for (const c of b.children ?? []) await put(c, made);
  };
  const n = pages(mark).length;
  toast(mark.url ? "Bookmark removed" : n ? `Folder removed, with ${n} ${n === 1 ? "bookmark" : "bookmarks"}` : "Folder removed", {
    action: { label: "Undo", onClick: () => void put(mark, parent, was.at).then(loadMarks) },
  });
}

function useMarkMenu(mark: PpBookmark, change: () => void): MenuEntry[] {
  if (mark.url)
    return [
      { label: "Open in a new tab", icon: <ExternalLink />, onSelect: () => behind(mark) },
      { label: "Edit", icon: <Pencil />, onSelect: () => setTimeout(change, 60) },
      {},
      { label: "Remove", icon: <Trash2 />, onSelect: () => void remove(mark) },
    ];
  const all = pages(mark);
  return [
    { label: all.length > 1 ? `Open all ${all.length} in tabs` : "Open in a new tab", icon: <ExternalLink />, disabled: !all.length || all.length > 30, onSelect: () => void all.reduce((p, b) => p.then(() => web("new", { text: b.url, back: true })), Promise.resolve<unknown>(null)) },
    { label: "Rename", icon: <Pencil />, onSelect: () => setTimeout(() => useFolders.setState({ naming: mark.id }), 60) },
    { label: "New folder in it", icon: <FolderPlus />, onSelect: () => (openFolder(mark.id), void makeFolder(mark.id)) },
    {},
    { label: "Remove", icon: <Trash2 />, onSelect: () => void remove(mark) },
  ];
}

const Mark = memo(function Mark({ mark, tall, held, into, style }: { mark: PpBookmark; tall: boolean; held: boolean; into: boolean; style?: React.CSSProperties }) {
  const open = useFolders((s) => s.open.includes(mark.id));
  const naming = useFolders((s) => s.naming === mark.id);
  const [editing, setEditing] = useState(false);
  const menu = useMarkMenu(mark, () => setEditing(true));
  const name = mark.title || mark.url || "Folder";
  const folder = !mark.url;
  const hooks = { "data-mark": mark.id, ...(folder ? { "data-folder": "" } : {}) };
  if (naming)
    return (
      <form className={cn("mark", tall && "tall")} {...hooks} onSubmit={(e) => (e.preventDefault(), (document.activeElement as HTMLElement | null)?.blur())}>
        <Folder className="i" />
        <input
          autoFocus
          aria-label="Name of the folder"
          maxLength={80}
          defaultValue={mark.title}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), useFolders.setState({ naming: null }))}
          onBlur={(e) => {
            const title = e.target.value.trim();
            useFolders.setState({ naming: null });
            if (title && title !== mark.title) void edit({ do: "set", id: mark.id, title });
          }}
        />
      </form>
    );
  return (
    <>
      <ContextMenu items={menu}>
        <button
          type="button"
          {...hooks}
          style={style}
          className={cn("mark", tall && "tall", open && "open", held && "held", into && (folder ? "take" : "join"))}
          title={mark.url ? `${mark.title}\n${mark.url}` : mark.title}
          aria-expanded={folder ? open : undefined}
          onPointerDown={(e) => grabMark(e, mark)}
          onPointerEnter={() => folder && glide(mark.id)}
          onClick={(e) => (mark.url ? (openFolder(null), e.ctrlKey ? behind(mark) : go(mark)) : open ? shut(mark.id) : openFolder(mark.id))}
          onAuxClick={(e) => e.button === 1 && mark.url && behind(mark)}
        >
          {folder ? open || into ? <FolderOpen className="i" /> : <Folder className="i" /> : <Fav url={mark.url} />}
          <span className="n">{name}</span>
          {folder && tall ? <ChevronRight className="i more" /> : null}
        </button>
      </ContextMenu>
      {editing ? <Edit mark={mark} onDone={() => setEditing(false)} /> : null}
    </>
  );
});

const shut = (id: string) => useFolders.setState((s) => ({ open: s.open.slice(0, Math.max(0, s.open.indexOf(id))) }));

/** With one folder open, the pointer opens the next, as in a menu. */
function glide(id: string) {
  const { open } = useFolders.getState();
  if (open.length && !open.includes(id) && !useMarkDrag.getState().held) openFolder(id);
}

/** A place of the browser's own, such as "Other bookmarks": it opens, but stays where it is. */
function Root({ mark, tall = false }: { mark: PpBookmark; tall?: boolean }) {
  const open = useFolders((s) => s.open.includes(mark.id));
  const into = useMarkDrag((s) => s.aim?.into === mark.id);
  return (
    <button type="button" data-root={mark.id} className={cn("mark", tall && "tall", open && "open", into && "take")} aria-expanded={open} onPointerEnter={() => glide(mark.id)} onClick={() => (open ? openFolder(null) : openFolder(mark.id))}>
      <Folder className="i" />
      <span className="n">{mark.title}</span>
      {tall ? <ChevronRight className="i more" /> : null}
    </button>
  );
}

function PromptlyFolder({ tall = false }: { tall?: boolean }) {
  const open = useFolders((s) => s.open[0] === PROMPTLY);
  return (
    <button type="button" data-root={PROMPTLY} className={cn("mark", tall && "tall", open && "open")} title="Your Promptly apps" aria-expanded={open} onPointerEnter={() => glide(PROMPTLY)} onClick={() => openFolder(open ? null : PROMPTLY)}>
      <PromptlyLogo className="fav-img size-4" />
      <span className="n">Promptly</span>
      {tall ? <ChevronRight className="i more" /> : null}
    </button>
  );
}

function Edit({ mark, onDone }: { mark: PpBookmark; onDone: () => void }) {
  const [title, setTitle] = useState(mark.title);
  const [url, setUrl] = useState(mark.url ?? "");
  const full = /^[a-z]+:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
  const fine = URL.canParse(full) && /^https?:/.test(full);
  const save = () => {
    if (!fine) return;
    void edit({ do: "set", id: mark.id, title: title.trim() || new URL(full).hostname, url: full });
    onDone();
  };
  return (
    <Dialog
      open
      size="sm"
      onOpenChange={(o) => !o && onDone()}
      title="Edit bookmark"
      footer={
        <>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!fine} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <Field label="Name">
          <Input autoFocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Address">
          <Input value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/** The folders that are open, each beside the one it is in. */
export function Folders() {
  const { open } = useFolders();
  const marks = useWebStore((s) => s.marks);
  useEffect(() => {
    if (!open.length) return;
    const away = (e: Event) => {
      const at = e.target as Element | null;
      if (at?.closest(".folder, [data-mark], [data-root], [data-radix-popper-content-wrapper], [role=dialog]")) return;
      openFolder(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || useMarkDrag.getState().held || useFolders.getState().naming) return;
      useFolders.setState((s) => ({ open: s.open.slice(0, -1) }));
    };
    const blur = () => !useMarkDrag.getState().held && openFolder(null);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", blur);
    };
  }, [open.length]);
  return createPortal(
    <div className="br-over">
      {open.map((id, i) => {
        if (id === PROMPTLY) return <Panel key={id} id={id} level={0} />;
        const mark = findMark(marks, id)?.mark;
        return mark?.children ? <Panel key={id} id={id} level={i} mark={mark} /> : null;
      })}
    </div>,
    document.body,
  );
}

function Panel({ id, level, mark }: { id: string; level: number; mark?: PpBookmark }) {
  const box = useRef<HTMLDivElement>(null);
  const held = useMarkDrag((s) => s.held);
  const [at, setAt] = useState<{ left: number; top: number; from: string } | null>(null);
  const count = mark?.children?.length;
  useLayoutEffect(() => {
    const by = document.querySelector(`[data-mark="${CSS.escape(id)}"], [data-root="${CSS.escape(id)}"]`)?.getBoundingClientRect();
    const own = box.current?.getBoundingClientRect();
    if (!by || !own) return;
    const beside = level > 0 || !!document.querySelector(`.shelf [data-mark="${CSS.escape(id)}"], .shelf [data-root="${CSS.escape(id)}"]`);
    const [w, h] = [box.current!.offsetWidth, box.current!.offsetHeight];
    const right = by.right + 6 + w <= window.innerWidth;
    const left = beside ? (right ? by.right + 6 : by.left - w - 6) : Math.min(by.left, window.innerWidth - w - 8);
    const top = beside ? by.top - 5 : by.bottom + 5;
    setAt({ left: Math.max(8, left), top: Math.max(8, Math.min(top, window.innerHeight - h - 8)), from: beside ? (right ? "left top" : "right top") : "top left" });
  }, [id, level, count]);
  const step = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const now = all.indexOf(document.activeElement as HTMLElement);
    all[(now + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    e.preventDefault();
  };
  return (
    <div ref={box} data-over className={cn("folder", sorting(held))} style={at ? { left: at.left, top: at.top, transformOrigin: at.from } : { visibility: "hidden" }} onKeyDown={step}>
      {mark ? (
        <ContextMenu items={[{ label: "New folder", icon: <FolderPlus />, onSelect: () => void makeFolder(mark.id) }]}>
          <div className="list" data-marks={mark.id} data-way="col">
            <Sorted parent={mark.id} list={mark.children ?? []} way="col" />
            {count ? null : <p className="none">Drag a bookmark in here</p>}
          </div>
        </ContextMenu>
      ) : (
        <Apps />
      )}
    </div>
  );
}

/** The Promptly folder: the person's own apps, each opened as if it were a program of its own. */
function Apps() {
  const chosen = useWebStore((s) => s.look.apps);
  const server = useWebStore((s) => s.state?.server);
  const [choosing, setChoosing] = useState(false);
  if (!server)
    return (
      <div className="none">
        <p>Choose your Promptly server first. Its apps then open from here.</p>
        <Button size="sm" onClick={() => (openFolder(null), void promptly()?.show(true))}>
          Go to Promptly
        </Button>
      </div>
    );
  const list = choosing ? APPS : APPS.filter((a) => chosen.includes(a.id));
  return (
    <>
      <div className="list">
        {list.map((a) => {
          const on = chosen.includes(a.id);
          return (
            <button
              key={a.id}
              type="button"
              className={cn("mark tall", choosing && !on && "off")}
              role={choosing ? "checkbox" : undefined}
              aria-checked={choosing ? on : undefined}
              onAuxClick={(e) => e.button === 1 && !choosing && void web("app", { text: a.id, back: true })}
              onClick={(e) => {
                if (choosing) return setLook({ apps: on ? chosen.filter((c) => c !== a.id) : [...chosen, a.id] });
                openFolder(null);
                void web("app", { text: a.id, back: e.ctrlKey });
              }}
            >
              <img src={appPicture(a.id)} alt="" width={18} height={18} className="fav-img" draggable={false} />
              <span className="n">{a.name}</span>
              {choosing && on ? <Check className="i more" /> : null}
            </button>
          );
        })}
        {list.length ? null : <p className="none">No apps chosen yet</p>}
      </div>
      <button type="button" className="mark tall foot-row" onClick={() => setChoosing(!choosing)}>
        {choosing ? <Check className="i" /> : list.length ? <Settings2 className="i" /> : <Plus className="i" />}
        <span className="n">{choosing ? "Done" : "Choose apps"}</span>
      </button>
    </>
  );
}

/** The bookmark that is being dragged, under the pointer. */
export function MarkInHand() {
  const { held, x, y, aim } = useMarkDrag();
  if (!held?.id) return null;
  return createPortal(
    <div className={cn("hand", aim?.into && "small")} data-over aria-hidden style={{ transform: `translate(${x - 14}px, ${y - 15}px)` }}>
      {held.url ? <Fav url={held.url} /> : <Folder className="i" />}
      <span className="n">{held.title || held.url}</span>
    </div>,
    document.body,
  );
}
