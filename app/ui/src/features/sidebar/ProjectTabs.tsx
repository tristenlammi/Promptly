import { ArrowLeft, ArrowRight, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { ContextMenu, DropdownMenu, IconButton, toast, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import { deleteTab, shiftTab, showTab, type ProjectTab } from "@/stores";

/** The actions on a tab: in its context menu, and in the "more" button while it is showing. */
function tabMenu(t: ProjectTab, tabs: ProjectTab[], onEdit: (t: ProjectTab) => void): MenuEntry[] {
  const at = tabs.indexOf(t);
  return [
    { label: "Rename or choose projects…", icon: <Pencil />, onSelect: () => onEdit(t) },
    { label: "Move left", icon: <ArrowLeft />, disabled: at === 0, onSelect: () => shiftTab(t.id, -1) },
    { label: "Move right", icon: <ArrowRight />, disabled: at === tabs.length - 1, onSelect: () => shiftTab(t.id, 1) },
    {},
    {
      label: "Delete tab",
      icon: <Trash2 />,
      danger: true,
      onSelect: () => {
        const undo = deleteTab(t.id);
        toast(`Deleted the tab ${t.name}`, { description: "Its projects are still under All.", action: { label: "Undo", onClick: undo } });
      },
    },
  ];
}

/**
 * The tabs above the list: All, then the ones the person made ("Work", "Personal"). `waiting`
 * is how many chats need the person behind each. Left and right move between them. More than fit
 * on a line go onto the next, so no tab and no count is ever out of sight.
 */
export function ProjectTabs({
  tabs,
  current,
  waiting,
  onNew,
  onEdit,
}: {
  tabs: ProjectTab[];
  current: string | null;
  waiting: Record<string, number>;
  onNew: () => void;
  onEdit: (t: ProjectTab) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const showing = tabs.find((t) => t.id === current);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = [...(strip.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])];
    const at = all.indexOf(e.target as HTMLElement);
    const to = { ArrowRight: (at + 1) % all.length, ArrowLeft: (at - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (at < 0 || to === undefined) return;
    e.preventDefault();
    all[to]?.focus();
    all[to]?.click();
  };

  const tab = (id: string | null, name: string) => {
    const on = id === current;
    const n = id ? (waiting[id] ?? 0) : 0;
    return (
      <button
        key={id ?? "all"}
        type="button"
        role="tab"
        aria-selected={on}
        aria-label={n > 0 ? `${name}, ${n} ${n === 1 ? "needs" : "need"} you` : name}
        tabIndex={on ? 0 : -1}
        title={id ? name : "Every project"}
        onClick={() => void showTab(id)}
        className={cn(
          "inline-flex h-7 max-w-36 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-sm focus-visible:-outline-offset-2 focus-ring",
          on ? "bg-active font-medium text-fg" : "text-fg-muted hover:bg-hover hover:text-fg",
        )}
      >
        <span className="truncate">{name}</span>
        {n > 0 ? <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-2xs font-semibold tabular-nums text-on-accent">{n > 9 ? "9+" : n}</span> : null}
      </button>
    );
  };

  return (
    <div className="flex shrink-0 items-start gap-0.5 pb-1.5 pl-2 pr-3">
      <div ref={strip} role="tablist" aria-label="Project tabs" onKeyDown={onKeyDown} className="flex min-w-0 flex-wrap items-center gap-0.5">
        {tab(null, "All")}
        {tabs.map((t) => (
          <ContextMenu key={t.id} items={tabMenu(t, tabs, onEdit)}>
            {tab(t.id, t.name)}
          </ContextMenu>
        ))}
      </div>
      {showing ? <DropdownMenu trigger={<IconButton size="sm" label={`Actions for the tab ${showing.name}`} icon={<MoreHorizontal />} />} items={tabMenu(showing, tabs, onEdit)} /> : null}
      <IconButton size="sm" label="New tab" icon={<Plus />} onClick={onNew} />
    </div>
  );
}
