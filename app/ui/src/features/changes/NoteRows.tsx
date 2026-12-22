import { MessageSquare, Pencil, Trash2 } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Button, IconButton, Kbd, Textarea } from "@/components/ui";
import { removeNote, updateNote, type Note } from "./notes";

/** The box for writing a note on the selected lines. Mod+Enter adds it, Esc cancels. */
export function NoteComposer({
  where,
  draft,
  onDraft,
  onAdd,
  onCancel,
}: {
  where: string;
  draft: string;
  onDraft: (text: string) => void;
  onAdd: () => void;
  onCancel: () => void;
}) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (draft.trim()) onAdd();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <div className="border-y border-accent-border bg-surface px-3 py-2 font-sans">
      <div className="mb-1.5 text-xs text-fg-muted">
        Note for the agent{where ? <> on {where}</> : " on this file"}
      </div>
      <Textarea
        autoFocus
        value={draft}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={onKey}
        placeholder="What should change here?"
        minRows={2}
        maxRows={8}
        aria-label="Note for the agent"
      />
      <div className="mt-1.5 flex items-center justify-end gap-2">
        <span className="mr-auto text-2xs text-fg-subtle">
          <Kbd chord="mod+enter" /> to add
        </span>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" onClick={onAdd} disabled={!draft.trim()}>
          Add note
        </Button>
      </div>
    </div>
  );
}

/** A note already written, shown under the lines it is about. */
export function NoteCard({ threadId, note, detached }: { threadId: string; note: Note; detached?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note.text);
  if (editing)
    return (
      <NoteComposer
        where={note.where}
        draft={text}
        onDraft={setText}
        onAdd={() => {
          updateNote(threadId, note.id, text.trim());
          setEditing(false);
        }}
        onCancel={() => {
          setText(note.text);
          setEditing(false);
        }}
      />
    );
  return (
    <div className="flex items-start gap-2 border-y border-accent-border bg-accent-soft/40 px-3 py-1.5 font-sans text-sm">
      <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-accent-text" />
      <div className="min-w-0 flex-1">
        <div className="text-2xs text-fg-subtle">
          {note.where || "This file"}
          {detached ? " (those lines are not shown in this comparison)" : ""}
        </div>
        <div className="whitespace-pre-wrap break-words text-fg">{note.text}</div>
      </div>
      <IconButton size="xs" label="Edit note" icon={<Pencil />} onClick={() => setEditing(true)} />
      <IconButton size="xs" label="Delete note" icon={<Trash2 />} onClick={() => removeNote(threadId, note.id)} />
    </div>
  );
}
