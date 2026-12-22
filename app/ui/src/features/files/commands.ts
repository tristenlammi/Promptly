import { createElement } from "react";
import { Search, FileSearch } from "lucide-react";
import { showRightTab } from "@/app/layout";
import { parseHash } from "@/app/router";
import { registerCommand } from "@/lib/commands";
import { workspaceKey } from "@/stores/git";
import type { CommandArgsMap } from "@/lib/commands";
import "./shortcuts";
import { ancestorsOf } from "./paths";
import { expandAll, hasUnsaved, openFileTab, requestFilterFocus, setMode } from "./store";

/** What `files.openFile` takes. `path` is relative to the workspace, with forward slashes. */
export type OpenFileArgs = CommandArgsMap["files.openFile"];

/** Opens the right panel on the Files tab and shows the file, at the line if given. */
export function openFileAt({ workspace, path, line }: OpenFileArgs): void {
  const key = workspaceKey(workspace);
  const clean = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!clean) return;
  expandAll(key, ancestorsOf(clean));
  setMode(key, "files");
  openFileTab(key, clean, line);
  showRightTab("files", { toggle: false });
}

/** The key of the workspace the route shows (the same string `workspaceKey` gives). */
function currentKey(): string | null {
  const r = parseHash(window.location.hash);
  if (r.name === "thread") return `thread:${r.threadId}`;
  if (r.name === "project") return `project:${r.projectId}`;
  return null;
}

/** Registers the palette commands. Runs once, when the feature is first imported. */
function install(): void {
  if (typeof window === "undefined") return;

  // With arguments it opens that file; run plainly it shows the Files panel's filter, and from
  // the palette it asks which file first.
  registerCommand({
    id: "files.openFile",
    title: "Go to file…",
    group: "Go to",
    keywords: ["open", "file", "quick open", "find file"],
    icon: createElement(FileSearch),
    when: () => currentKey() !== null,
    argument: {
      kind: "file",
      prompt: "Open which file?",
      toArgs: (path, { workspace }) => (workspace ? { workspace, path } : null),
    },
    run: (args) => {
      if (args) return openFileAt(args);
      const key = currentKey();
      if (!key) return;
      showRightTab("files", { toggle: false });
      requestFilterFocus(key);
    },
  });
  registerCommand({
    id: "files.searchInFiles",
    title: "Search in files",
    group: "Go to",
    keywords: ["grep", "find in project", "text search"],
    icon: createElement(Search),
    run: () => {
      const key = currentKey();
      if (!key) return;
      showRightTab("files", { toggle: false });
      setMode(key, "search");
    },
  });

  // Unsaved edits live in memory: ask before the window goes away.
  window.addEventListener("beforeunload", (e) => {
    if (hasUnsaved()) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

install();
