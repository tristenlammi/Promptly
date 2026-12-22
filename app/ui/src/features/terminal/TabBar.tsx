import { ChevronDown, Pencil, Play, Plus, X, MessageSquarePlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DropdownMenu, IconButton, type MenuEntry } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { ProjectScript, Terminal } from "@/protocol";

export interface TabBarProps {
  tabs: Terminal[];
  activeId: string | null;
  names: Record<string, string>;
  scripts: ProjectScript[];
  /** The engine is not connected: opening is not possible. */
  offline: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onNew: () => void;
  /** Sends the shown terminal's output with the thread's next message. Absent: no thread. */
  onSendToAgent?: (() => void) | undefined;
  onRunScript: (script: ProjectScript) => void;
  /** Opens the project's settings, where its scripts are edited. Absent: no project. */
  onEditScripts?: () => void;
  /** Hides the whole drawer. */
  onHide?: () => void;
}

/** A renamed tab shows its name; several plain "Terminal" tabs are told apart by number. */
export function tabTitle(t: Terminal, names: Record<string, string>, all: Terminal[] = []): string {
  if (names[t.id]) return names[t.id]!;
  const plain = all.filter((x) => x.title === t.title && !names[x.id]);
  return t.title === "Terminal" && plain.length > 1 ? `Terminal ${plain.indexOf(t) + 1}` : t.title;
}

/** The row of terminal tabs with "+" and the scripts menu. Double-click (or F2) renames. */
export function TabBar(p: TabBarProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const scriptItems: MenuEntry[] = [
    { label: "Project scripts", heading: true },
    ...(p.scripts.length
      ? p.scripts.map<MenuEntry>((s) => ({ label: s.name, icon: <Play />, onSelect: () => p.onRunScript(s) }))
      : [{ label: "No scripts for this project yet", disabled: true }]),
    ...(p.onEditScripts ? [{}, { label: "Edit scripts…", icon: <Pencil />, onSelect: p.onEditScripts }] : []),
  ];

  return (
    <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-sidebar pl-1 pr-1.5">
      <div role="tablist" aria-label="Terminals" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {p.tabs.map((t) => (
          <Tab
            key={t.id}
            terminal={t}
            title={tabTitle(t, p.names, p.tabs)}
            active={t.id === p.activeId}
            editing={editing === t.id}
            onSelect={() => p.onSelect(t.id)}
            onClose={() => p.onClose(t.id)}
            onStartRename={() => setEditing(t.id)}
            onFinishRename={(name) => {
              setEditing(null);
              if (name !== null) p.onRename(t.id, name);
            }}
          />
        ))}
      </div>
      {p.onSendToAgent ? (
        <IconButton label="Send output to the agent (the selection, or the last lines)" size="sm" icon={<MessageSquarePlus />} onClick={p.onSendToAgent} />
      ) : null}
      <IconButton
        label="New terminal"
        shortcut="terminal.new"
        size="sm"
        icon={<Plus />}
        disabled={p.offline}
        onClick={p.onNew}
      />
      <DropdownMenu
        trigger={<IconButton label="Run a project script" size="sm" icon={<ChevronDown />} disabled={p.offline} />}
        items={scriptItems}
      />
      {p.onHide ? <IconButton label="Hide terminal" shortcut="app.toggleTerminal" size="sm" icon={<X />} onClick={p.onHide} /> : null}
    </div>
  );
}

function Tab({
  terminal,
  title,
  active,
  editing,
  onSelect,
  onClose,
  onStartRename,
  onFinishRename,
}: {
  terminal: Terminal;
  title: string;
  active: boolean;
  editing: boolean;
  onSelect: () => void;
  onClose: () => void;
  onStartRename: () => void;
  onFinishRename: (name: string | null) => void;
}) {
  const exited = terminal.exit_code != null;
  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={onSelect}
      onDoubleClick={onStartRename}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        } else if (e.key === "F2") {
          onStartRename();
        }
      }}
      className={cn(
        "group flex h-6 max-w-[200px] shrink-0 cursor-default items-center gap-1.5 rounded-md pl-2 pr-0.5 text-sm focus-ring",
        active ? "bg-active text-fg" : "text-fg-muted hover:bg-hover hover:text-fg",
      )}
    >
      {editing ? (
        <RenameInput initial={title} onDone={onFinishRename} />
      ) : (
        <span className={cn("truncate", exited && "text-fg-subtle")}>{title}</span>
      )}
      {exited ? (
        <span
          className={cn(
            "shrink-0 rounded-sm px-1 text-2xs",
            terminal.exit_code === 0 ? "bg-muted text-fg-muted" : "bg-danger-soft text-danger-text",
          )}
        >
          exit {terminal.exit_code}
        </span>
      ) : null}
      <button
        type="button"
        aria-label={`Close ${title}`}
        tabIndex={-1}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className="flex size-4 shrink-0 items-center justify-center rounded-sm text-fg-subtle opacity-60 hover:bg-hover hover:text-fg group-hover:opacity-100 [&_svg]:size-3"
      >
        <X />
      </button>
    </div>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (name: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  const finish = (v: string | null) => {
    if (finished.current) return;
    finished.current = true;
    onDone(v);
  };
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      aria-label="Terminal name"
      defaultValue={initial}
      maxLength={60}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value);
        else if (e.key === "Escape") finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
      className="h-5 w-28 rounded-xs border border-border-strong bg-canvas px-1 text-sm text-fg outline-none"
    />
  );
}
