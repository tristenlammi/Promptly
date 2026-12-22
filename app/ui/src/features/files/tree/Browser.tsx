import { FolderX, Search, Unplug, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { EmptyState, ErrorState, IconButton, Input, Skeleton } from "@/components/ui";
import { useIsOnline } from "@/stores";
import type { WorkspaceRef } from "@/protocol";
import { clearFilterFocus } from "../store";
import { FileTree } from "./FileTree";
import { FilterList, useFileSearch } from "./FilterList";
import { useGitMarks } from "./gitMarks";
import { useFileTree } from "./useFileTree";

interface Props {
  workspace: WorkspaceRef;
  memoryKey: string;
  expanded: string[];
  activePath: string | null;
  focusSignal: number;
  onOpen: (path: string) => void;
}

/** The files mode of the panel: the filter box over either the tree or the fuzzy results. */
export function Browser({ workspace, memoryKey, expanded, activePath, focusSignal, onOpen }: Props) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const treeEl = useRef<HTMLDivElement>(null);
  const online = useIsOnline();
  const tree = useFileTree(workspace, memoryKey, expanded);
  const marks = useGitMarks(workspace);
  const search = useFileSearch(workspace, query);
  const filtering = query.trim() !== "";

  useEffect(() => {
    if (focusSignal > 0) {
      input.current?.focus();
      clearFilterFocus(memoryKey);
    }
  }, [focusSignal, memoryKey]);

  const results = search.entries.filter((e) => !e.is_dir);
  const clamped = Math.min(cursor, Math.max(0, results.length - 1));

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape" && query) {
      setQuery("");
      setCursor(0);
      e.preventDefault();
      e.stopPropagation();
    } else if (filtering && e.key === "ArrowDown") {
      setCursor(Math.min(results.length - 1, clamped + 1));
      e.preventDefault();
    } else if (filtering && e.key === "ArrowUp") {
      setCursor(Math.max(0, clamped - 1));
      e.preventDefault();
    } else if (filtering && e.key === "Enter") {
      const hit = results[clamped];
      if (hit) onOpen(hit.path);
      e.preventDefault();
    } else if (!filtering && e.key === "ArrowDown") {
      treeEl.current?.focus();
      e.preventDefault();
    }
  };

  const root = tree.root;
  let body;
  if (filtering) {
    if (search.status === "error") body = <ErrorState compact title="Search failed" message={search.error ?? ""} />;
    else if (search.status === "ready" && results.length === 0)
      body = <EmptyState compact icon={<Search />} title="No files match" description="Names are matched loosely: letters in order are enough." />;
    else if (search.status !== "ready" && results.length === 0) body = <ListSkeleton />;
    else body = <FilterList entries={results} cursor={clamped} activePath={activePath} marks={marks} onOpen={onOpen} onCursor={setCursor} />;
  } else if (root?.gone) {
    body = <EmptyState compact icon={<FolderX />} title="This folder has gone" description="It was moved or deleted. Open another project, or restore the folder." />;
  } else if (!root || (root.status === "loading" && root.entries.length === 0)) {
    body = online ? (
      <ListSkeleton />
    ) : (
      <EmptyState compact icon={<Unplug />} title="Not connected" description="The files show again when the app reconnects to its engine." />
    );
  } else if (root.status === "error" && root.entries.length === 0) {
    body = <ErrorState compact title="Couldn't list the files" message={root.error ?? ""} onRetry={tree.reload} />;
  } else if (root.status === "ready" && root.entries.length === 0) {
    body = <EmptyState compact icon={<FolderX />} title="This folder is empty" description="Files the agent or you create show up here." />;
  } else {
    body = <FileTree memoryKey={memoryKey} rows={tree.rows} activePath={activePath} marks={marks} onOpen={onOpen} scrollRef={treeEl} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-2 py-1.5">
        <Input
          ref={input}
          size="sm"
          aria-label="Filter files"
          placeholder="Filter files"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
          }}
          onKeyDown={onKey}
          leading={<Search />}
          trailing={
            query ? (
              <IconButton
                size="xs"
                label="Clear filter"
                icon={<X />}
                onClick={() => {
                  setQuery("");
                  input.current?.focus();
                }}
              />
            ) : undefined
          }
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-2 px-3 py-2" aria-busy="true" aria-label="Loading files">
      {["w-3/5", "w-4/5", "w-2/5", "w-3/4", "w-1/2", "w-2/3"].map((w, i) => (
        <Skeleton key={i} className={`h-3 ${w}`} />
      ))}
    </div>
  );
}
