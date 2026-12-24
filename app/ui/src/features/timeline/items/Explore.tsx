import { withinFolder } from "@/lib/format";
import { useThreadRoot } from "../model/root";
import { Copy, ExternalLink, FileText, Globe, Search as SearchIcon, Telescope } from "lucide-react";
import { memo } from "react";
import { useShallow } from "zustand/react/shallow";
import { IconButton } from "@/components/ui";
import { openExternal } from "@/lib/openExternal";
import { openLink } from "@/lib/openLink";
import type { Item } from "@/protocol";
import { useThreadDetailStore } from "@/stores";
import { copyText, revealFile } from "../model/actions";
import { defaultExpanded, EXPLORE_DEFAULT, useExpanded } from "../model/collapse";
import { exploreLabel, fileReadLabel, searchLabel, webLabel } from "../model/describe";
import { exploreKey } from "../model/rows";
import { RowShell } from "../parts/RowShell";

type Kind<T extends Item["kind"]["type"]> = Extract<Item["kind"], { type: T }>;

/** A list of paths; each opens in the Files panel. */
function PathList({ threadId, paths }: { threadId: string; paths: readonly string[] }) {
  const root = useThreadRoot(threadId);
  return (
    <ul className="flex flex-col py-0.5">
      {paths.map((p) => (
        <li key={p}>
          <button
            type="button"
            onClick={() => revealFile({ threadId, path: p })}
            className="flex h-6 max-w-full items-center gap-1.5 rounded-sm px-1 font-mono text-[12px] text-fg-muted hover:text-accent-text hover:underline focus-ring"
            title={`Open ${p}`}
          >
            <FileText className="size-3 shrink-0 text-fg-subtle" aria-hidden />
            <span className="truncate">{withinFolder(p, root)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function FileRead({ item }: { item: Item }) {
  const k = item.kind as Kind<"file_read">;
  const [open, toggle] = useExpanded(item.id, defaultExpanded(item));
  const single = k.paths.length === 1 ? k.paths[0] : undefined;
  const root = useThreadRoot(item.thread_id);
  return (
    <RowShell
      icon={<FileText />}
      title={fileReadLabel(k, item.status === "in_progress", root)}
      status={item.status}
      open={open}
      onToggle={toggle}
      actions={
        single ? <IconButton size="xs" label="Open in Files" icon={<ExternalLink />} onClick={() => revealFile({ threadId: item.thread_id, path: single })} /> : null
      }
    >
      {k.paths.length ? <PathList threadId={item.thread_id} paths={k.paths} /> : null}
    </RowShell>
  );
}

export function Search({ item }: { item: Item }) {
  const k = item.kind as Kind<"search">;
  const [open, toggle] = useExpanded(item.id, defaultExpanded(item));
  return (
    <RowShell
      icon={<SearchIcon />}
      title={searchLabel(k, item.status === "in_progress")}
      meta={k.summary && !open ? <span className="max-w-[16rem] truncate">{k.summary}</span> : null}
      status={item.status}
      open={open}
      onToggle={toggle}
      actions={<IconButton size="xs" label="Copy search" icon={<Copy />} onClick={() => void copyText(k.query, "Search copied")} />}
    >
      <div className="flex flex-col gap-1 py-0.5 text-sm text-fg-muted">
        <div>
          <span className="text-fg-subtle">Query </span>
          <code className="font-mono text-[12px] text-fg">{k.query}</code>
          {k.path ? (
            <>
              <span className="text-fg-subtle"> in </span>
              <code className="font-mono text-[12px] text-fg">{k.path}</code>
            </>
          ) : null}
        </div>
        {k.summary ? <div>{k.summary}</div> : null}
      </div>
    </RowShell>
  );
}

export function Web({ item }: { item: Item }) {
  const k = item.kind as Kind<"web">;
  const [open, toggle] = useExpanded(item.id, defaultExpanded(item));
  return (
    <RowShell
      icon={<Globe />}
      title={webLabel(k, item.status === "in_progress")}
      status={item.status}
      open={open}
      onToggle={k.summary || k.url ? toggle : undefined}
      actions={
        k.url ? <IconButton size="xs" label="Open in browser" icon={<ExternalLink />} onClick={() => openExternal(k.url ?? "")} /> : null
      }
    >
      {k.summary || k.url ? (
        <div className="flex flex-col gap-1 py-0.5 text-sm text-fg-muted">
          {k.summary ? <p>{k.summary}</p> : null}
          {k.url ? (
            <a
              href={k.url}
              onClick={(e) => {
                e.preventDefault();
                openLink(k.url ?? "", e);
              }}
              className="truncate font-mono text-[12px] text-accent-text hover:underline focus-ring"
            >
              {k.url}
            </a>
          ) : null}
        </div>
      ) : null}
    </RowShell>
  );
}

/** Several reads and searches in a row: one line ("Explored 6 files, 2 searches"). */
export const ExploreGroup = memo(function ExploreGroup({ threadId, itemIds }: { threadId: string; itemIds: readonly string[] }) {
  const items = useThreadDetailStore(
    useShallow((s) => {
      const all = s.details[threadId]?.data?.items;
      return itemIds.map((id) => all?.[id]).filter((x): x is Item => !!x);
    }),
  );
  const [open, toggle] = useExpanded(exploreKey(itemIds[0] ?? ""), EXPLORE_DEFAULT);
  const running = items.some((i) => i.status === "in_progress");
  const failed = items.some((i) => i.status === "failed");
  return (
    <RowShell
      icon={<Telescope />}
      title={exploreLabel(items)}
      status={running ? "in_progress" : failed ? "failed" : "completed"}
      open={open}
      onToggle={toggle}
    >
      <div className="flex flex-col border-l border-border-subtle pl-1">
        {items.map((it) => (
          <div key={it.id} data-item-id={it.id} data-kind={it.kind.type}>
            {it.kind.type === "file_read" ? <FileRead item={it} /> : <Search item={it} />}
          </div>
        ))}
      </div>
    </RowShell>
  );
});
