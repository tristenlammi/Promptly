import { AppWindow } from "lucide-react";
import { useState } from "react";
import { Button, Popover } from "@/components/ui";
import type { Project } from "@/protocol";
import { plural } from "@/lib/format";
import { Fav } from "../Fav";
import { hostOf, useWebStore, web } from "../store";
import { openProjectTabs } from "./chats";

/** On the Projects side: the pages a project has in the browser. They stay there; from here one goes to them. */
export function ProjectPages({ project }: { project: Project }) {
  const state = useWebStore((s) => s.state);
  const [open, setOpen] = useState(false);
  if (!state) return null;
  const group = state.groups.find((g) => g.project === project.id);
  const tabs = group ? state.tabs.filter((t) => t.group === group.id) : [];
  const kept = group ? undefined : state.kept?.find((k) => k.project === project.id);
  const count = tabs.length || kept?.tabs.length || 0;
  const rows = group ? tabs.map((t) => ({ id: t.id as number | undefined, url: t.url, title: t.title, app: t.app })) : (kept?.tabs ?? []).map(([url, title]) => ({ id: undefined, url, title, app: undefined }));
  const label = count ? `${plural(count, "tab")} in the browser` : "Its tabs in the browser";
  const go = (id?: number) => {
    setOpen(false);
    if (id) void web("show").then(() => web("select", { id }));
    else void openProjectTabs(project);
  };
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-80 max-w-[calc(100vw-16px)] p-1.5"
      trigger={
        <button type="button" title={label} aria-label={label} className="no-drag inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs tabular-nums text-fg-muted hover:bg-hover hover:text-fg focus-ring [&_svg]:size-4">
          <AppWindow />
          {count ? <span aria-hidden>{count}</span> : null}
        </button>
      }
    >
      {rows.length ? (
        <ul className="max-h-80 overflow-y-auto">
          {rows.map((t, i) => (
            <li key={t.id ?? i}>
              <button type="button" className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-hover focus-ring" onClick={() => go(t.id)}>
                <Fav url={t.url} app={t.app} />
                <span className="min-w-0 flex-1 truncate">{t.title || t.url || "New tab"}</span>
                <span className="max-w-28 shrink-0 truncate text-xs text-fg-subtle">{hostOf(t.url).replace(/^www\./, "")}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2 pb-2 pt-1.5 text-fg-muted">A group of tabs in the browser can belong to {project.name}. This chat can then read them and open more.</p>
      )}
      {tabs.length ? null : (
        <div className={rows.length ? "mt-1 border-t border-border pt-1.5" : ""}>
          <Button size="sm" variant={rows.length ? "secondary" : "primary"} onClick={() => go()}>
            {rows.length ? "Open them again" : "Start a group for it"}
          </Button>
        </div>
      )}
    </Popover>
  );
}
