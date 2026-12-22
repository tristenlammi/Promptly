import { FolderTree } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog, EmptyState, PanelGroup, PanelHandle, ResizablePanel, SegmentedControl } from "@/components/ui";
import { workspaceKey } from "@/stores/git";
import type { WorkspaceRef } from "@/protocol";
import "./commands";
import { GrepView } from "./grep/GrepView";
import type { GrepOptions } from "./grep/useGrep";
import { useWatch } from "./live";
import { closeTab, isDirty, openFileTab, setActive, setMode, useMemory, type PanelMode } from "./store";
import { Browser } from "./tree/Browser";
import { TabBar } from "./viewer/TabBar";
import { Viewer } from "./viewer/Viewer";

/** At this width the viewer sits beside the tree; narrower, below it. */
export const SIDE_BY_SIDE_WIDTH = 640;

/** The Files panel: browse, read and lightly edit the workspace, and search it. */
export function FilesPanel({ workspace }: { workspace: WorkspaceRef | null }) {
  if (!workspace) {
    return <EmptyState compact icon={<FolderTree />} title="No project open" description="Open a project or a thread to browse its files." />;
  }
  return <WorkspaceFiles key={workspaceKey(workspace)} workspace={workspace} />;
}

function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) setW(last.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function WorkspaceFiles({ workspace }: { workspace: WorkspaceRef }) {
  const key = workspaceKey(workspace);
  const memory = useMemory(key);
  const root = useRef<HTMLDivElement>(null);
  const width = useWidth(root);
  const wide = width >= SIDE_BY_SIDE_WIDTH;
  const [grep, setGrep] = useState<GrepOptions>({ query: "", regex: false, caseSensitive: false });
  const [closing, setClosing] = useState<string | null>(null);

  useWatch(workspace);

  const open = useCallback((path: string, line?: number) => openFileTab(key, path, line), [key]);
  const requestClose = (path: string) => {
    if (isDirty(memory, path)) setClosing(path);
    else closeTab(key, path);
  };

  const hasViewer = memory.tabs.length > 0 && memory.active !== null;
  const list =
    memory.mode === "search" ? (
      <GrepView workspace={workspace} options={grep} onOptions={setGrep} onOpen={open} />
    ) : (
      <Browser
        workspace={workspace}
        memoryKey={key}
        expanded={memory.expanded}
        activePath={memory.active}
        focusSignal={memory.focusFilter}
        onOpen={(p) => open(p)}
      />
    );

  const top = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-2 py-1">
        <SegmentedControl<PanelMode>
          size="sm"
          aria-label="Files view"
          value={memory.mode}
          onChange={(m) => setMode(key, m)}
          segments={[
            { value: "files", label: "Files" },
            { value: "search", label: "Search" },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1">{list}</div>
    </div>
  );

  const viewer = hasViewer ? (
    <div className="flex h-full min-h-0 flex-col">
      <TabBar
        tabs={memory.tabs}
        active={memory.active}
        dirty={(p) => isDirty(memory, p)}
        onSelect={(p) => setActive(key, p)}
        onClose={requestClose}
      />
      <div className="min-h-0 flex-1">
        {memory.active ? <Viewer key={memory.active} workspace={workspace} memoryKey={key} path={memory.active} panelRef={root} /> : null}
      </div>
    </div>
  ) : null;

  return (
    <div ref={root} className="h-full min-h-0 bg-canvas" data-layout={wide ? "side" : "stacked"}>
      {viewer ? (
        <PanelGroup key={wide ? "h" : "v"} orientation={wide ? "horizontal" : "vertical"}>
          <ResizablePanel id="files-list" defaultSize={wide ? 260 : "38"} minSize={wide ? 180 : "15"}>
            {top}
          </ResizablePanel>
          <PanelHandle orientation={wide ? "vertical" : "horizontal"} />
          <ResizablePanel id="files-viewer" minSize={wide ? 240 : "25"}>
            {viewer}
          </ResizablePanel>
        </PanelGroup>
      ) : (
        top
      )}
      <ConfirmDialog
        open={closing !== null}
        onOpenChange={(o) => {
          if (!o) setClosing(null);
        }}
        title="Close without saving?"
        description={`${closing ?? "This file"} has unsaved changes. Closing it throws them away.`}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => {
          if (closing) closeTab(key, closing);
        }}
      />
    </div>
  );
}
