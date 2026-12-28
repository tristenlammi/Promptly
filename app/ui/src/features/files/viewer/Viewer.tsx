import { writeClipboard } from "@/lib/clipboard";
import { FileX2, ImageOff } from "lucide-react";
import { useMemo, useState, type RefObject } from "react";
import { navigate } from "@/app/router";
import { Button, Callout, ConfirmDialog, EmptyState, ErrorState, SegmentedControl, Skeleton, toast } from "@/components/ui";
import { languageFromPath } from "@/components/ui";
import { call } from "@/lib/engine";
import { isAway, theComputer } from "@/lib/away";
import { errorMessage } from "@/lib/engine/types";
import { useShortcut } from "@/lib/keys";
import { useSettings } from "@/stores";
import type { FilesReadResult, WorkspaceRef } from "@/protocol";
import "../shortcuts";
import { sizeLabel } from "../paths";
import { getMemory, gotoLine, isDirty, setDraft, setWrap, useMemory } from "../store";
import { FindBar, GotoBar } from "./Bars";
import { Editor } from "./Editor";
import { PathBar } from "./PathBar";
import { HIGHLIGHT_MAX_CHARS, splitLines, TextView, type FindMatch } from "./TextView";
import { useFileDoc } from "./useFileDoc";

interface Props {
  workspace: WorkspaceRef;
  memoryKey: string;
  path: string;
  /** The whole panel: shortcuts act only while focus is inside it. */
  panelRef: RefObject<HTMLElement | null>;
}

const MAX_MATCHES = 5000;

/** Every place `query` occurs (plain text, ignoring case), in reading order. */
export function findMatches(lines: string[], query: string): FindMatch[] {
  const out: FindMatch[] = [];
  if (!query) return out;
  const needle = query.toLowerCase();
  for (let i = 0; i < lines.length && out.length < MAX_MATCHES; i++) {
    const hay = (lines[i] ?? "").toLowerCase();
    for (let at = hay.indexOf(needle); at >= 0 && out.length < MAX_MATCHES; at = hay.indexOf(needle, at + needle.length)) {
      out.push({ line: i + 1, start: at, end: at + needle.length });
    }
  }
  return out;
}

function isSvg(path: string, file: FilesReadResult): boolean {
  return file.mime === "image/svg+xml" || path.toLowerCase().endsWith(".svg");
}

function svgSource(file: FilesReadResult): string | null {
  if (file.text != null) return file.text;
  if (!file.data_base64) return null;
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(file.data_base64), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

function svgUrl(file: FilesReadResult, source: string | null | undefined): string | null {
  if (file.data_base64) return `data:image/svg+xml;base64,${file.data_base64}`;
  return source != null ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}` : null;
}

/** One open file: what it holds (text, picture, or a reason it cannot be shown) and what can be done with it. */
export function Viewer({ workspace, memoryKey, path, panelRef }: Props) {
  const memory = useMemory(memoryKey);
  const settings = useSettings();
  const { doc, goneFromDisk, reload, setText } = useFileDoc(workspace, path);

  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [findSignal, setFindSignal] = useState(0);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoSignal, setGotoSignal] = useState(0);
  const [svgMode, setSvgMode] = useState<"image" | "source">("image");
  const [saving, setSaving] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const file = doc.status === "ready" ? doc.file : null;
  const svg = file ? isSvg(path, file) : false;
  const draft = memory.drafts[path];
  const editing = !!draft;
  const dirty = isDirty(memory, path);
  const wrap = memory.wrap;
  const language = languageFromPath(path);

  const picture = file && !svg && file.data_base64 && file.mime?.startsWith("image/") ? file : null;
  const sourceText = file ? (svg ? svgSource(file) : file.text) : null;
  const isText = !!file && sourceText != null && !picture && (!file.binary || svg) && (!svg || svgMode === "source" || editing);
  const textual = !!file && sourceText != null && !picture && (!file.binary || svg);
  const canEdit = textual && !file.truncated && !isAway();
  const editHint = isAway()
    ? `Files are edited at ${theComputer()}.`
    : file?.truncated
    ? "Editing is off: this file is too large to open fully."
    : file?.binary && !svg
      ? "Editing is off for binary files."
      : "Editing is not available for this file.";

  const lines = useMemo(() => splitLines(sourceText ?? ""), [sourceText]);
  // While editing, find looks through what is being written, not what was opened.
  const editLines = useMemo(() => (editing && draft ? draft.text.split("\n") : null), [editing, draft]);
  const matches = useMemo(() => (findOpen ? findMatches(editLines ?? lines, findQuery) : []), [findOpen, editLines, lines, findQuery]);
  const current = matches.length === 0 ? -1 : Math.min(findIndex, matches.length - 1);
  const target = memory.goto && memory.goto.path === path ? memory.goto : null;

  const diskText = textual && sourceText != null ? sourceText.replace(/\r\n/g, "\n") : null;
  const changedOnDisk = editing && diskText !== null && draft.base !== diskText;

  const inPanel = () => !!panelRef.current?.contains(document.activeElement);

  const startEdit = () => {
    if (!canEdit || sourceText == null) return;
    const crlf = sourceText.includes("\r\n");
    const t = sourceText.replace(/\r\n/g, "\n");
    setDraft(memoryKey, path, { base: t, text: t, crlf });
    setFindOpen(false);
  };
  const stopEdit = () => {
    if (dirty) setConfirmLeave(true);
    else setDraft(memoryKey, path, null);
  };

  const save = async () => {
    const d = getMemory(memoryKey).drafts[path];
    if (!d || d.text === d.base || saving) return;
    if (changedOnDisk) {
      toast.warning("This file changed on disk", { description: "Choose Reload from disk or Keep my version first." });
      return;
    }
    const written = d.crlf ? d.text.replace(/\n/g, "\r\n") : d.text;
    setSaving(true);
    try {
      await call("files.write", { workspace, path, text: written });
      const latest = getMemory(memoryKey).drafts[path];
      if (latest) setDraft(memoryKey, path, { ...latest, base: d.text });
      setText(written);
    } catch (e) {
      toast.error("Couldn't save the file", { description: errorMessage(e) });
    } finally {
      setSaving(false);
    }
  };

  const openWith = async (how: "editor" | "file_manager" | "default") => {
    const line = how === "editor" ? target?.line : undefined;
    try {
      await call("files.open", { workspace, path, line: line ?? null, with: how, editor: settings?.editor ?? null });
    } catch (e) {
      toast.error(how === "editor" ? "Couldn't open your editor" : "Couldn't open the file", {
        description: errorMessage(e),
        action: how === "editor" ? { label: "Open settings", onClick: () => navigate({ name: "settings", section: "projects" }) } : undefined,
      });
    }
  };

  const copyPath = async () => {
    try {
      await writeClipboard(path);
      toast.success("Path copied");
    } catch {
      toast.error("Couldn't copy the path");
    }
  };

  const openGoto = () => {
    setFindOpen(false);
    setGotoOpen(true);
    setGotoSignal((n) => n + 1);
  };
  const openFind = () => {
    setGotoOpen(false);
    setFindOpen(true);
    setFindSignal((n) => n + 1);
  };

  useShortcut("files.find", () => {
    if (!inPanel() || !isText) return false;
    openFind();
  });
  useShortcut("files.goToLine", () => {
    if (!inPanel() || !textual) return false;
    openGoto();
  });
  useShortcut("files.save", () => {
    if (!inPanel() || !editing) return false;
    void save();
  });

  let body;
  if (doc.status === "loading") {
    body = (
      <div className="flex flex-col gap-2 p-3" aria-busy="true" aria-label="Loading file">
        {["w-2/3", "w-1/2", "w-3/4", "w-2/5", "w-3/5", "w-1/2", "w-2/3"].map((w, i) => (
          <Skeleton key={i} className={`h-3 ${w}`} />
        ))}
      </div>
    );
  } else if (doc.status === "error") {
    body = doc.gone ? (
      <EmptyState compact icon={<FileX2 />} title="This file isn't there any more" description="It was moved or deleted." />
    ) : (
      <ErrorState compact title="Couldn't open this file" message={doc.message} onRetry={reload} />
    );
  } else if (picture) {
    body = <PictureView file={picture} path={path} />;
  } else if (svg && svgMode === "image" && !editing) {
    const url = svgUrl(doc.file, sourceText);
    body = url ? <PictureView file={doc.file} path={path} url={url} /> : <BinaryState file={doc.file} onOpen={() => void openWith("default")} />;
  } else if (!textual) {
    body = <BinaryState file={doc.file} onOpen={() => void openWith("default")} />;
  } else if (editing) {
    body = (
      <Editor
        value={draft.text}
        onChange={(v) => setDraft(memoryKey, path, { ...draft, text: v })}
        target={target}
        found={findOpen && current >= 0 && matches[current] ? { ...matches[current]!, nonce: `${findQuery}\n${current}\n${findSignal}` } : null}
        indentFrom={draft.base}
      />
    );
  } else {
    body = <TextView lines={lines} text={sourceText ?? ""} language={svg ? "xml" : language} wrap={wrap} matches={matches} current={current} target={target} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-canvas">
      <PathBar
        path={path}
        editing={editing}
        dirty={dirty}
        saving={saving}
        canEdit={canEdit}
        editHint={editHint}
        isText={textual && (!svg || svgMode === "source" || editing)}
        wrap={wrap}
        findOpen={findOpen}
        onEdit={editing ? stopEdit : startEdit}
        onSave={() => void save()}
        onWrap={() => setWrap(memoryKey, !wrap)}
        onFind={() => (findOpen ? setFindOpen(false) : openFind())}
        onGoto={openGoto}
        onCopy={() => void copyPath()}
        onOpen={(how) => void openWith(how)}
      />
      {file && svg && !editing ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-border-subtle px-2 py-1">
          <SegmentedControl
            size="sm"
            aria-label="SVG view"
            value={svgMode}
            onChange={setSvgMode}
            segments={[
              { value: "image", label: "Image" },
              { value: "source", label: "View source" },
            ]}
          />
        </div>
      ) : null}
      {findOpen && isText ? (
        <FindBar
          query={findQuery}
          onQuery={(q) => {
            setFindQuery(q);
            setFindIndex(0);
          }}
          count={matches.length}
          index={current}
          onStep={(d) => matches.length > 0 && setFindIndex((i) => (Math.min(i, matches.length - 1) + d + matches.length) % matches.length)}
          onClose={() => {
            setFindOpen(false);
            // Back to the text, at what was found.
            if (editing) panelRef.current?.querySelector<HTMLTextAreaElement>("textarea[aria-label='File editor']")?.focus();
          }}
          focusSignal={findSignal}
        />
      ) : null}
      {gotoOpen && textual ? (
        <GotoBar lineCount={lines.length} onGo={(n) => gotoLine(memoryKey, path, n)} onClose={() => setGotoOpen(false)} focusSignal={gotoSignal} />
      ) : null}
      {file?.truncated ? (
        <Callout tone="info" className="m-2 mb-0">
          This file is {sizeLabel(file.size)}. Only the first 2 MB is shown, and it can't be edited here.
        </Callout>
      ) : null}
      {changedOnDisk ? (
        <Callout
          tone="warning"
          title="This file changed on disk"
          className="m-2 mb-0"
          action={
            <div className="flex flex-col gap-1">
              <Button size="sm" onClick={() => diskText !== null && setDraft(memoryKey, path, { ...draft, base: diskText, text: diskText })}>
                Reload from disk
              </Button>
              <Button size="sm" variant="ghost" onClick={() => diskText !== null && setDraft(memoryKey, path, { ...draft, base: diskText })}>
                Keep my version
              </Button>
            </div>
          }
        >
          Something else changed it while you were editing. Reloading drops your edits; keeping yours replaces the disk version when you save.
        </Callout>
      ) : null}
      {goneFromDisk && file ? (
        <Callout tone="warning" className="m-2 mb-0">
          {editing ? "This file was deleted from disk. Saving will create it again." : "This file is no longer on disk. What you see is the last version read."}
        </Callout>
      ) : null}
      <div className="min-h-0 flex-1">{body}</div>
      {file && textual ? (
        <div className="flex h-6 shrink-0 items-center gap-3 border-t border-border-subtle px-2 text-xs text-fg-subtle">
          <span>{editing ? "Editing" : svg ? "xml" : language || "text"}</span>
          <span>{lines.length.toLocaleString()} lines</span>
          <span>{sizeLabel(file.size)}</span>
          {!editing && (sourceText?.length ?? 0) > HIGHLIGHT_MAX_CHARS ? <span title="Colouring is off for files this large">plain text</span> : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={confirmLeave}
        onOpenChange={setConfirmLeave}
        title="Discard your changes?"
        description={`You have unsaved changes in ${path}. Leaving the editor throws them away.`}
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        destructive
        onConfirm={() => setDraft(memoryKey, path, null)}
      />
    </div>
  );
}

function PictureView({ file, path, url }: { file: FilesReadResult; path: string; url?: string }) {
  const [dims, setDims] = useState<string | null>(null);
  const src = url ?? `data:${file.mime ?? "image/png"};base64,${file.data_base64 ?? ""}`;
  return (
    <div className="flex h-full min-h-0 flex-col items-center overflow-auto p-4">
      <div className="rounded-md border border-border bg-subtle p-2">
        <img
          alt={path}
          src={src}
          className="max-h-[60vh] max-w-full"
          onLoad={(e) => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
          onError={() => setDims(null)}
        />
      </div>
      <p className="mt-2 text-xs text-fg-subtle">
        {dims ? `${dims} · ` : ""}
        {sizeLabel(file.size)}
        {file.mime ? ` · ${file.mime}` : ""}
      </p>
    </div>
  );
}

function BinaryState({ file, onOpen }: { file: FilesReadResult; onOpen: () => void }) {
  return (
    <EmptyState
      compact
      icon={<ImageOff />}
      title="This is a binary file"
      description={`${sizeLabel(file.size)}. It can't be shown as text here.`}
      action={
        <Button size="sm" onClick={onOpen}>
          Open with default program
        </Button>
      }
    />
  );
}
