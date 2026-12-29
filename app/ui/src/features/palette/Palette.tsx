import { Command } from "cmdk";
import { Search } from "lucide-react";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { useCurrentWorkspace } from "@/app/context";
import { href, navigate } from "@/app/router";
import { Kbd, Spinner } from "@/components/ui";
import { runCommand, useCommandAvailable, useCommands, type AnyCommand } from "@/lib/commands";
import { chordFor, useActions } from "@/lib/keys";
import { openNewThread } from "@/features/sidebar/NewThreadDialog";
import { useOrganising, useProjects, useThreads } from "@/stores";
import { buildSections, type Row, type Section } from "./build";
import { MODE_LABEL, MODE_PREFIX, parseQuery, type Mode } from "./modes";
import { closePalette } from "./openState";
import { recordRecent, useRecentCommandIds } from "./recents";
import { RowContent, rowLabel } from "./Rows";
import { useFileSearch } from "./useFileSearch";

export const OPEN_FILE_COMMAND = "files.openFile";

const PLACEHOLDER: Record<Mode, string> = {
  all: "Ask or find",
  commands: "Run a command…",
  threads: "Go to a chat…",
  projects: "Go to a project…",
  files: "Open a file of this workspace…",
  shortcuts: "Find a keyboard shortcut…",
};

const KEYBOARD_SETTINGS = href({ name: "settings", section: "keyboard" });

/** The palette's inside: mounted only while it is open, so every open starts clean. */
export function Palette({ initial }: { initial: string }) {
  const [query, setQuery] = useState(initial);
  const deferred = useDeferredValue(query);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useCommands();
  const filesAvailable = useCommandAvailable(OPEN_FILE_COMMAND);
  // A command that asks for its argument in a second step.
  const [asking, setAsking] = useState<AnyCommand | null>(null);
  const parsed = parseQuery(deferred, filesAvailable);
  const { mode, text } = asking ? { mode: asking.argument?.kind === "file" ? ("files" as const) : ("commands" as const), text: deferred.trim() } : parsed;

  const { threads, status: threadStatus } = useThreads(null);
  const { projects } = useProjects();
  const { archived } = useOrganising();
  const recents = useRecentCommandIds();
  const actionDefs = useActions();
  const actions = useMemo(() => actionDefs.map((action) => ({ action, chord: chordFor(action.id) })), [actionDefs]);
  const workspace = useCurrentWorkspace();
  const files = useFileSearch(workspace, text, mode === "files");

  const sections = useMemo<Section[]>(() => {
    if (asking && asking.argument?.kind === "text") {
      return text ? [{ id: "answer", heading: asking.title, rows: [{ kind: "answer", key: "answer", text }] }] : [];
    }
    if (mode === "files") {
      const rows: Row[] = files.entries.map((e) => ({
        kind: "file",
        key: `file:${e.path}`,
        path: e.path,
        name: e.name,
      }));
      return rows.length ? [{ id: "files", heading: text ? "Files" : "Recent files", rows }] : [];
    }
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const base = buildSections({ mode, text, commands, recents, threads, projects, archived, actions }, (id) => names.get(id) ?? "");
    // What was typed is always worth a question too.
    if (mode === "all" && text && projects.length) return [...base, { id: "ask", heading: "Ask", rows: [{ kind: "ask", key: "ask", text }] }];
    if (mode !== "shortcuts") return base;
    return [
      ...base,
      { id: "link", heading: "Customize", rows: [{ kind: "link", key: "link:keyboard", title: "Change shortcuts in Settings" }] },
    ];
  }, [asking, mode, text, commands, recents, threads, projects, archived, actions, files.entries]);

  const rowCount = sections.reduce((n, s) => n + s.rows.length, 0);

  // The highlighted row is controlled so that Enter always has one: the first row of a new
  // search, and it stays put while results are replaced under it.
  const [picked, setPicked] = useState({ key: "", text: "" });
  const keys = sections.flatMap((s) => s.rows.map((r) => r.key));
  const highlighted = picked.text === deferred && keys.includes(picked.key) ? picked.key : (keys[0] ?? "");

  function choose(row: Row) {
    switch (row.kind) {
      case "command": {
        const c = row.command;
        if (c.disabledReason?.()) return;
        recordRecent(c.id);
        if (c.argument) {
          setAsking(c);
          setQuery("");
          return;
        }
        closePalette();
        void c.run();
        return;
      }
      case "answer":
        runAsked(row.text);
        return;
      case "thread":
        closePalette();
        navigate({ name: "thread", threadId: row.thread.id });
        return;
      case "project":
        closePalette();
        navigate({ name: "project", projectId: row.project.id });
        return;
      case "newThread":
        closePalette();
        runCommand("thread.new", { projectId: row.project.id });
        return;
      case "file":
        if (asking) {
          runAsked(row.path);
          return;
        }
        if (!workspace) return;
        closePalette();
        runCommand("files.openFile", { workspace, path: row.path, ...(row.line ? { line: row.line } : {}) });
        return;
      case "ask":
        closePalette();
        openNewThread(null, row.text);
        return;
      case "link":
        closePalette();
        navigate({ name: "settings", section: "keyboard" });
        return;
      case "shortcut":
        return;
    }
  }

  /** Runs the command that asked, with the answer; stays open if the answer is not enough. */
  function runAsked(answer: string) {
    const arg = asking?.argument;
    if (!asking || !arg) return;
    const args = arg.toArgs(answer, { workspace });
    if (args === null) return;
    closePalette();
    void asking.run(args);
  }

  function emptyMessage(): string {
    if (asking?.argument?.kind === "text") return asking.argument.prompt;
    if (mode === "files") {
      if (!workspace) return "Open a project or a chat to find its files.";
      if (files.error) return files.error;
      if (files.loading) return "Looking for files…";
      return text ? `No file matches “${text}”.` : "No files to show yet.";
    }
    if (mode === "threads" && threadStatus === "loading" && threads.length === 0) return "Loading chats…";
    if (text) return `Nothing matches “${text}”.`;
    return "Nothing here yet.";
  }

  const hints: { mode: Exclude<Mode, "all">; text: string }[] = [
    { mode: "commands", text: "commands" },
    { mode: "threads", text: "chats" },
    { mode: "projects", text: "projects" },
    ...(filesAvailable ? [{ mode: "files" as const, text: "files" }] : []),
    { mode: "shortcuts", text: "shortcuts" },
  ];

  return (
    <Command
      label="Search"
      shouldFilter={false}
      loop
      vimBindings={false}
      value={highlighted}
      onValueChange={(key) => setPicked({ key, text: deferred })}
      className="flex min-h-0 flex-col"
    >
      <Command.List className="bx-list">
        {sections.map((s) => (
          <Command.Group
            key={s.id}
            heading={s.heading}
          >
            {s.rows.map((row) => (
              <Command.Item
                key={row.key}
                value={row.key}
                aria-label={rowLabel(row)}
                onSelect={() => choose(row)}
                className="bx-row"
              >
                <RowContent row={row} heading={s.heading} />
              </Command.Item>
            ))}
            {s.more ? (
              <div className="px-2 py-1 text-xs text-fg-subtle">
                {s.more.toLocaleString()} more not shown. Keep typing to narrow the list.
              </div>
            ) : null}
          </Command.Group>
        ))}
        {rowCount === 0 ? (
          <div role="status" className="px-3 py-6 text-center text-sm text-fg-subtle">
            {emptyMessage()}
          </div>
        ) : null}
      </Command.List>

      <div role="status" aria-live="polite" className="sr-only">
        {rowCount === 0 ? "" : `${rowCount} results`}
      </div>

      <div className="flex shrink-0 items-center gap-2 px-5 pt-1.5 text-xs text-fg-muted max-[720px]:gap-1.5 max-[720px]:px-3.5">
        {asking ? (
          <>
            <span className="rounded-sm bg-subtle px-1.5 py-0.5 text-fg-muted">{asking.title}</span>
            <span>Backspace to go back</span>
          </>
        ) : mode === "all" && text === "" ? (
          <>
            <span className="max-[720px]:hidden">Start with</span>
            {hints.map((h) => (
              <button
                key={h.mode}
                type="button"
                className="focus-ring inline-flex items-center gap-1 rounded-sm px-1 py-0.5 hover:bg-hover hover:text-fg max-[720px]:h-small max-[720px]:rounded-btn max-[720px]:bg-well max-[720px]:px-2.5 max-[720px]:[&>:first-child]:hidden"
                onClick={() => {
                  setQuery(MODE_PREFIX[h.mode]);
                  inputRef.current?.focus();
                }}
              >
                <Kbd>{MODE_PREFIX[h.mode]}</Kbd>
                <span>{h.text}</span>
              </button>
            ))}
          </>
        ) : (
          <>
            <span className="rounded-sm bg-subtle px-1.5 py-0.5 text-fg-muted">{MODE_LABEL[mode]}</span>
            {mode === "shortcuts" ? (
              <a
                href={KEYBOARD_SETTINGS}
                onClick={() => closePalette()}
                className="focus-ring rounded-sm px-1 text-accent-text underline-offset-2 hover:underline"
              >
                Customize in Settings
              </a>
            ) : null}
          </>
        )}
        <span className="ml-auto max-[720px]:hidden">Esc to close</span>
      </div>

      <div className="bx-in">
        <Search aria-hidden />
        <Command.Input
          ref={inputRef}
          autoFocus
          value={query}
          onValueChange={setQuery}
          onKeyDown={(e) => {
            // Backspace in an empty box goes back from the argument to the commands.
            if (asking && e.key === "Backspace" && query === "") {
              e.preventDefault();
              setAsking(null);
            }
          }}
          placeholder={asking?.argument?.prompt ?? PLACEHOLDER[mode]}
        />
        {mode === "files" && files.loading ? <Spinner size="sm" label="Searching files" /> : null}
      </div>
    </Command>
  );
}
