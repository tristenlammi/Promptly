import { useQuery } from "@tanstack/react-query";
import { Check, FileText, FolderOpen, Link2, NotebookPen, Upload, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { filesApi } from "@/api/files";
import type { Material } from "@/api/study";
import { AttachmentPickerModal } from "@/components/chat/AttachmentPickerModal";
import { Button } from "@/components/shared/Button";
import { Dialog } from "@/components/shared/Dialog";
import { SearchField, TextInput } from "@/components/shared/Field";
import { IconButton } from "@/components/shared/IconButton";
import { ListRow } from "@/components/shared/ListRow";
import { SkeletonRows } from "@/components/shared/Skeleton";
import { notesApi } from "@/notes/api";
import { apiErrorMessage } from "@/utils/apiError";

/* What to teach from: a file, a photo, notes, a link. Used when a course is
   started and at any time after. */

export interface Thing {
  kind: "file" | "note" | "link";
  id: string;
  name: string;
}

export const MOST = { file: 10, note: 10, link: 5 } as const;

export function asMaterial(things: Thing[]): Material {
  const of = (k: Thing["kind"]) => things.filter((t) => t.kind === k).map((t) => t.id);
  return { file_ids: of("file"), note_ids: of("note"), links: of("link") };
}

/** An address as somebody types it, or null when it isn't one. */
export function asLink(text: string): string | null {
  const t = text.trim();
  if (!t || /\s/.test(t)) return null;
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`);
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname.includes(".") ? u.toString() : null;
  } catch {
    return null;
  }
}

const ICON = { file: FileText, note: NotebookPen, link: Link2 };

export function Things({ things, onChange }: { things: Thing[]; onChange: (t: Thing[]) => void }) {
  if (!things.length) return null;
  return (
    <ul className="grid gap-0.5">
      {things.map((t) => {
        const Icon = ICON[t.kind];
        return (
          <li key={`${t.kind}${t.id}`} className="study-in flex min-h-[44px] items-center gap-2.5">
            <Icon className="h-[18px] w-[18px] shrink-0 text-[var(--text-muted)]" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{t.name}</span>
            <IconButton label={`Leave out ${t.name}`} icon={X} onClick={() => onChange(things.filter((x) => x !== t))} />
          </li>
        );
      })}
    </ul>
  );
}

/** Pick things; ``onAdd`` gets them all at once. */
export function MaterialDialog({ open, onClose, onAdd, busy }: { open: boolean; onClose: () => void; onAdd: (t: Thing[]) => void; busy?: boolean }) {
  const [things, setThings] = useState<Thing[]>([]);
  const [link, setLink] = useState("");
  const [picker, setPicker] = useState(false);
  const [notes, setNotes] = useState(false);
  const [loading, setLoading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setThings([]);
    setLink("");
    setError(null);
  }, [open]);

  const add = (more: Thing[]) =>
    setThings((was) => {
      const all = [...was, ...more.filter((m) => !was.some((w) => w.kind === m.kind && w.id === m.id))];
      return all.filter((t, i) => all.slice(0, i).filter((x) => x.kind === t.kind).length < MOST[t.kind]);
    });
  const upload = async (files: FileList | null) => {
    setError(null);
    for (const f of Array.from(files ?? []).slice(0, MOST.file)) {
      setLoading((n) => n + 1);
      try {
        const got = await filesApi.upload("mine", f, null, "chat");
        add([{ kind: "file", id: got.id, name: got.filename }]);
      } catch (e) {
        setError(apiErrorMessage(e, `${f.name} couldn't be added.`));
      } finally {
        setLoading((n) => n - 1);
      }
    }
  };
  const addLink = (): Thing[] | null => {
    if (!link.trim()) return [];
    const u = asLink(link);
    if (!u) {
      setError("That doesn't look like a web address.");
      return null;
    }
    setLink("");
    setError(null);
    return [{ kind: "link", id: u, name: u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") }];
  };
  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title="What shall I teach from?"
        description="A chapter, a worksheet, your notes, a page on the web. Each lesson then uses the pages about that idea."
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={loading > 0 || (!things.length && !link.trim())}
              onClick={() => {
                const last = addLink();
                if (last) onAdd([...things, ...last]);
              }}
            >
              Add
            </Button>
          </>
        }
      >
        <div className="grid gap-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Button size="lg" leftIcon={<Upload className="h-[18px] w-[18px]" />} loading={loading > 0} onClick={() => input.current?.click()}>
              File or photo
            </Button>
            <Button size="lg" leftIcon={<FolderOpen className="h-[18px] w-[18px]" />} onClick={() => setPicker(true)}>
              From Files
            </Button>
            <Button size="lg" leftIcon={<NotebookPen className="h-[18px] w-[18px]" />} onClick={() => setNotes(true)}>
              From Notes
            </Button>
          </div>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            data-testid="study-material-file"
            onChange={(e) => {
              void upload(e.target.files);
              e.target.value = "";
            }}
          />
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const l = addLink();
              if (l) add(l);
            }}
          >
            <TextInput value={link} onChange={(e) => setLink(e.target.value)} inputMode="url" autoCapitalize="off" autoComplete="off" aria-label="A link" placeholder="Or paste a link" className="flex-1" />
          </form>
          <Things things={things} onChange={setThings} />
          {error && (
            <p role="alert" className="text-[15px] text-[var(--text-muted)]">
              {error}
            </p>
          )}
        </div>
      </Dialog>
      <AttachmentPickerModal
        open={picker}
        onClose={() => setPicker(false)}
        alreadyAttached={[]}
        onAttach={(fs) => {
          add(fs.map((f) => ({ kind: "file" as const, id: f.id, name: f.filename })));
          setPicker(false);
        }}
      />
      <NotePicker open={notes} onClose={() => setNotes(false)} onPick={(n) => add(n.map((x) => ({ kind: "note" as const, id: x.id, name: x.name })))} />
    </>
  );
}

/** Your own notes, to tick. */
function NotePicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (n: { id: string; name: string }[]) => void }) {
  const [q, setQ] = useState("");
  const [words, setWords] = useState("");
  const [picked, setPicked] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (open) setPicked([]);
  }, [open]);
  useEffect(() => {
    const t = window.setTimeout(() => setWords(q.trim()), 250);
    return () => window.clearTimeout(t);
  }, [q]);
  const list = useQuery({ queryKey: ["study", "note-picker", words], queryFn: () => notesApi.list("home", { q: words || undefined, limit: 60 }), enabled: open, staleTime: 30_000 });
  const mine = useMemo(() => (list.data?.notes ?? []).filter((n) => n.is_owner), [list.data]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="From Notes"
      footer={
        <Button
          variant="primary"
          disabled={!picked.length}
          onClick={() => {
            onPick(picked);
            onClose();
          }}
        >
          {picked.length > 1 ? `Use these ${picked.length}` : "Use this"}
        </Button>
      }
    >
      <SearchField value={q} onChange={setQ} label="Search your notes" placeholder="Search your notes" />
      <div className="mt-2 max-h-[46dvh] min-h-[180px] overflow-y-auto">
        {list.isLoading ? (
          <SkeletonRows count={4} />
        ) : list.isError ? (
          <p role="alert" className="py-8 text-center text-[var(--text-muted)]">
            Your notes couldn't be loaded.
          </p>
        ) : !mine.length ? (
          <p className="py-8 text-center text-[var(--text-muted)]">{words ? "No notes match that." : "You have no notes yet."}</p>
        ) : (
          mine.map((n) => {
            const name = n.title || n.snippet?.slice(0, 60) || "A note without a name";
            const on = picked.some((p) => p.id === n.id);
            return (
              <ListRow
                key={n.id}
                title={name}
                selected={on}
                trailing={on ? <Check className="h-5 w-5" aria-label="Picked" /> : undefined}
                onClick={() => setPicked(on ? picked.filter((p) => p.id !== n.id) : picked.length < MOST.note ? [...picked, { id: n.id, name }] : picked)}
              />
            );
          })
        )}
      </div>
    </Dialog>
  );
}
